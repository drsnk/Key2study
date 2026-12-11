import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Contrast,
  Eraser,
  Hand,
  Highlighter,
  Maximize2,
  Minus,
  PenTool,
  Plus,
  Trash2,
  Undo2,
} from 'lucide-react';
import { openPdfDocumentFromBuffer, PdfDocumentProxy } from '../lib/pdfjs';
import {
  PARSER_VERSION,
  extractAnswersFromPinnedPage,
  inspectSelectedPdfRegion,
  linkSectionQuestionsAndAnswers,
  parsePdfQuestionBank,
} from '../lib/pdfParser';
import {
  getDocumentAnnotations,
  getFileBuffer,
  savePageAnnotations,
  updateDocumentMeta,
} from '../lib/storage';
import {
  AnnotationStroke,
  AnnotationTool,
  AnswerKeyEntry,
  AppSettings,
  DocumentRecord,
  ParsedDocumentMap,
  QuestionAnchor,
  SectionCalibrationProfile,
  SelectionRole,
} from '../types';
import { PdfPageCanvas } from './PdfPageCanvas';
import { AnswerKeyPanel } from './AnswerKeyPanel';

interface ReaderViewProps {
  docRecord: DocumentRecord;
  settings: AppSettings;
  isActiveTab: boolean;
  onUpdateDocument: (updated: DocumentRecord) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
}

const PEN_COLORS = ['#1d6fc2', '#d63b2f', '#1c8c3a', '#171717', '#f1f5f9'];
const HIGHLIGHTER_COLORS = ['#ffe066', '#74c0fc', '#ffa8a8'];

export const ReaderView: React.FC<ReaderViewProps> = ({
  docRecord,
  settings,
  isActiveTab,
  onUpdateDocument,
  onUpdateSettings,
}) => {
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentProxy | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isReparsing, setIsReparsing] = useState(false);

  // Page natural dimensions (at scale = 1.0)
  const [pageSizes, setPageSizes] = useState<Array<{ width: number; height: number }>>([]);
  const [zoom, setZoom] = useState<number>(docRecord.zoom || 1);
  const [autoFitWidth, setAutoFitWidth] = useState<boolean>(false);
  const [currentPage, setCurrentPage] = useState<number>(docRecord.lastScrollPage || 1);
  const [pageInput, setPageInput] = useState<string>(String(docRecord.lastScrollPage || 1));

  // Virtualization: set of currently visible pages from IntersectionObserver
  const [visiblePages, setVisiblePages] = useState<Set<number>>(
    () => new Set([docRecord.lastScrollPage || 1])
  );

  // Split pane state (~70% left / ~30% right, collapsible & resizable)
  const [splitRatio, setSplitRatio] = useState<number>(settings.defaultSplitRatio || 0.7);
  const [isRightOpen, setIsRightOpen] = useState<boolean>(true);
  const [isDraggingSplit, setIsDraggingSplit] = useState<boolean>(false);

  // Active section, question highlight & spoiler reveal state
  const [parsedMap, setParsedMap] = useState<ParsedDocumentMap | null>(docRecord.parsedMap);
  const [manualPins, setManualPins] = useState<Record<string, number[]>>(
    docRecord.manualAnswerPages || {}
  );
  const [activeSectionId, setActiveSectionId] = useState<string>(
    docRecord.parsedMap?.sections[0]?.id ?? 'sec-1'
  );
  const [autoFollow, setAutoFollow] = useState<boolean>(settings.autoFollowSection);
  const [activeQNo, setActiveQNo] = useState<string | null>(null);
  const [activeQuestionKey, setActiveQuestionKey] = useState<string | null>(null);
  const [flashHighlight, setFlashHighlight] = useState<{
    page: number;
    qNo: string;
    nonce: number;
  } | null>(null);
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());
  const [calibration, setCalibration] = useState<SectionCalibrationProfile>(
    docRecord.calibration ?? { tocRegions: [] }
  );
  const [selectionRole, setSelectionRole] = useState<SelectionRole | null>(null);

  // Annotation state
  const [tool, setTool] = useState<AnnotationTool>('pan');
  const [penColor, setPenColor] = useState<string>(PEN_COLORS[0]);
  const [highlighterColor, setHighlighterColor] = useState<string>(HIGHLIGHTER_COLORS[0]);
  const [annotationsByPage, setAnnotationsByPage] = useState<Record<number, AnnotationStroke[]>>(
    {}
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollPaneRef = useRef<HTMLDivElement | null>(null);
  const pageWrapperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pinchStateRef = useRef<{ initialDist: number; initialZoom: number } | null>(null);
  const scrollSaveTimerRef = useRef<number | null>(null);
  const hasRestoredScrollRef = useRef<boolean>(false);
  const programmaticScrollLockUntilRef = useRef<number>(0);
  const currentYNormRef = useRef<number>(0);

  // Sync external spoiler / auto-follow settings
  useEffect(() => {
    setAutoFollow(settings.autoFollowSection);
  }, [settings.autoFollowSection]);

  // Load PDF binary from IndexedDB + annotations + clean up pdfDoc.destroy() on unmount!
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PdfDocumentProxy | null = null;
    hasRestoredScrollRef.current = false;

    const load = async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const buffer = await getFileBuffer(docRecord.hash);
        if (!buffer) {
          throw new Error('PDF file binary not found in local IndexedDB storage.');
        }

        loadedDoc = await openPdfDocumentFromBuffer(buffer);
        if (cancelled) {
          await loadedDoc.destroy();
          return;
        }

        // Measure first page as fast baseline for all page slots, then refine asynchronously
        const p1 = await loadedDoc.getPage(1);
        const vp1 = p1.getViewport({ scale: 1.0 });
        p1.cleanup();

        const initialSizes = Array.from({ length: loadedDoc.numPages }, () => ({
          width: vp1.width,
          height: vp1.height,
        }));

        if (cancelled) {
          await loadedDoc.destroy();
          return;
        }

        setPageSizes(initialSizes);
        setPdfDoc(loadedDoc);

        // Load saved annotations for this SHA-256 document
        const savedAnns = await getDocumentAnnotations(docRecord.hash);
        if (!cancelled) {
          setAnnotationsByPage(savedAnns);
        }

        // If document wasn't parsed yet, run parser once and cache in IndexedDB
        const needsInitialParse = !docRecord.parsedMap;
        const needsBackgroundUpgrade =
          Boolean(docRecord.parsedMap) && (docRecord.parsedMap?.version ?? 0) < PARSER_VERSION;

        if (needsInitialParse) {
          const map = await parsePdfQuestionBank(loadedDoc, undefined, docRecord.calibration);
          if (!cancelled) {
            setParsedMap(map);
            if (map.sections[0]) setActiveSectionId(map.sections[0].id);
            const updated = await updateDocumentMeta(docRecord.hash, {
              parsedMap: map,
              pageCount: loadedDoc.numPages,
              sectionCount: map.sections.length,
              answerCount: map.totalAnswers,
            });
            if (updated) onUpdateDocument(updated);
          }
        }

        // Fit width initially if zoom is default 1 and viewport is known
        if (scrollPaneRef.current && docRecord.zoom === 1) {
          const avail = scrollPaneRef.current.clientWidth - 48;
          if (avail > 200) {
            const fitScale = Math.min(1.6, Math.max(0.65, avail / vp1.width));
            setZoom(Number(fitScale.toFixed(2)));
          }
        }

        setIsLoading(false);

        // Non-blocking background refresh when an older cached map needs the updated parser
        if (needsBackgroundUpgrade && loadedDoc && !cancelled) {
          const activeDoc = loadedDoc;
          const savedPins = docRecord.manualAnswerPages || {};
          const savedCalibration = docRecord.calibration;
          setIsReparsing(true);
          (async () => {
            try {
              const freshMap = await parsePdfQuestionBank(activeDoc, undefined, savedCalibration);
              if (cancelled) return;

              // Re-apply any manually pinned answer key pages on top of the fresh map
              const pinEntries = Object.entries(savedPins).filter(([, pages]) => pages.length > 0);
              let finalMap = freshMap;
              if (pinEntries.length > 0) {
                const pinnedBySec = new Map<string, { lastPage: number; entries: AnswerKeyEntry[] }>();
                for (const [secId, pages] of pinEntries) {
                  const collected: AnswerKeyEntry[] = [];
                  for (const pageNum of pages) {
                    if (cancelled) return;
                    const extracted = await extractAnswersFromPinnedPage(
                      activeDoc,
                      pageNum,
                      savedCalibration
                    );
                    collected.push(...extracted);
                  }
                  if (collected.length > 0) {
                    pinnedBySec.set(secId, {
                      lastPage: pages[pages.length - 1],
                      entries: collected,
                    });
                  }
                }
                if (pinnedBySec.size > 0) {
                  const mergedSections = freshMap.sections.map((sec) => {
                    const pinData = pinnedBySec.get(sec.id);
                    if (!pinData) return sec;
                    const merged = new Map<number, AnswerKeyEntry>();
                    for (const a of sec.answers) merged.set(a.numericNo, a);
                    for (const a of pinData.entries) {
                      merged.set(a.numericNo, { ...a, sectionId: sec.id });
                    }
                    return {
                      ...sec,
                      answerKeyPage: pinData.lastPage,
                      isManualPin: true,
                      answers: Array.from(merged.values()).sort(
                        (a, b) => a.numericNo - b.numericNo
                      ),
                    };
                  });
                  const linked = linkSectionQuestionsAndAnswers(mergedSections);
                  finalMap = {
                    ...freshMap,
                    sections: linked,
                    totalAnswers: linked.reduce((sum, s) => sum + s.answers.length, 0),
                  };
                }
              }

              if (cancelled) return;
              setParsedMap(finalMap);
              setActiveSectionId((prev) =>
                finalMap.sections.some((s) => s.id === prev)
                  ? prev
                  : finalMap.sections[0]?.id ?? prev
              );
              const updated = await updateDocumentMeta(docRecord.hash, {
                parsedMap: finalMap,
                pageCount: activeDoc.numPages,
                sectionCount: finalMap.sections.length,
                answerCount: finalMap.totalAnswers,
              });
              if (!cancelled && updated) onUpdateDocument(updated);
            } catch {
              // Ignore cancellation or transient background re-index errors
            } finally {
              if (!cancelled) setIsReparsing(false);
            }
          })();
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to open PDF document.');
          setIsLoading(false);
        }
      }
    };

    load();

    return () => {
      cancelled = true;
      if (scrollSaveTimerRef.current) {
        window.clearTimeout(scrollSaveTimerRef.current);
      }
      if (loadedDoc) {
        loadedDoc.destroy().catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docRecord.hash]);

  // Restore saved scroll position once pages are mounted
  useEffect(() => {
    if (!pdfDoc || isLoading || hasRestoredScrollRef.current || pageSizes.length === 0) return;
    hasRestoredScrollRef.current = true;
    const targetPage = Math.max(1, Math.min(pdfDoc.numPages, docRecord.lastScrollPage || 1));
    requestAnimationFrame(() => {
      const pane = scrollPaneRef.current;
      const el = pageWrapperRefs.current.get(targetPage);
      if (pane && el) {
        pane.scrollTop = docRecord.lastScrollY > 0 ? docRecord.lastScrollY : el.offsetTop - 12;
      }
    });
  }, [pdfDoc, isLoading, pageSizes.length, docRecord.lastScrollPage, docRecord.lastScrollY]);

  // IntersectionObserver for Virtualized Canvas Rendering (fires once pages are mounted after isLoading becomes false)
  useEffect(() => {
    const root = scrollPaneRef.current;
    if (!root || !pdfDoc || isLoading || pageSizes.length === 0) return;

    const visibleSet = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const pAttr = (entry.target as HTMLElement).dataset.pageSlot;
          if (!pAttr) continue;
          const pNum = parseInt(pAttr, 10);
          if (entry.isIntersecting) {
            if (!visibleSet.has(pNum)) {
              visibleSet.add(pNum);
              changed = true;
            }
          } else {
            if (visibleSet.has(pNum)) {
              visibleSet.delete(pNum);
              changed = true;
            }
          }
        }
        if (changed) {
          setVisiblePages(new Set(visibleSet));
        }
      },
      {
        root,
        rootMargin: '900px 0px 900px 0px',
        threshold: 0.01,
      }
    );

    for (const el of pageWrapperRefs.current.values()) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, [pdfDoc, pageSizes.length, isLoading]);

  // Compute rendered page set:
  // - Up to 25 pages: render the entire document seamlessly so you can scroll freely without placeholders.
  // - Large PDFs (>25 pages): virtualize around visible pages + currentPage with ±2 buffer pages for smooth iPadOS RAM usage.
  const renderedPages = useMemo(() => {
    const set = new Set<number>();
    const maxP = pageSizes.length;
    if (maxP <= 25) {
      for (let p = 1; p <= maxP; p++) set.add(p);
      return set;
    }

    const addWindow = (p: number) => {
      for (let offset = -2; offset <= 2; offset++) {
        const candidate = p + offset;
        if (candidate >= 1 && candidate <= maxP) {
          set.add(candidate);
        }
      }
    };

    addWindow(currentPage);
    for (const p of visiblePages) {
      addWindow(p);
    }
    return set;
  }, [visiblePages, currentPage, pageSizes.length]);

  const handlePageDimensions = useCallback(
    (pageNumber: number, naturalW: number, naturalH: number) => {
      setPageSizes((prev) => {
        const existing = prev[pageNumber - 1];
        if (
          !existing ||
          (Math.abs(existing.width - naturalW) < 1 && Math.abs(existing.height - naturalH) < 1)
        ) {
          return prev;
        }
        const next = prev.slice();
        next[pageNumber - 1] = { width: naturalW, height: naturalH };
        return next;
      });
    },
    []
  );

  // Always normalize canonical two-way Question n <-> Answer Key n links (including cached IndexedDB docs)
  const sections = useMemo(
    () => (parsedMap ? linkSectionQuestionsAndAnswers(parsedMap.sections) : []),
    [parsedMap]
  );

  // Unified ordered list of navigable questions across all sections keyed by canonical Question n
  const navItems = useMemo(() => {
    const items: Array<{
      sectionId: string;
      sectionIndex: number;
      numericNo: number;
      qNo: string;
      question?: QuestionAnchor;
      answer?: AnswerKeyEntry;
    }> = [];

    for (let sIdx = 0; sIdx < sections.length; sIdx++) {
      const sec = sections[sIdx];
      const qMap = new Map<number, QuestionAnchor>();
      const aMap = new Map<number, AnswerKeyEntry>();
      const numSet = new Set<number>();

      for (const q of sec.questions) {
        qMap.set(q.numericNo, q);
        numSet.add(q.numericNo);
      }
      for (const a of sec.answers) {
        aMap.set(a.numericNo, a);
        numSet.add(a.numericNo);
      }

      const sortedNums = Array.from(numSet).sort((a, b) => a - b);
      for (const n of sortedNums) {
        items.push({
          sectionId: sec.id,
          sectionIndex: sIdx,
          numericNo: n,
          qNo: String(n),
          question: qMap.get(n),
          answer: aMap.get(n),
        });
      }
    }

    return items;
  }, [sections]);

  const activeNumericNo = useMemo(() => {
    if (!activeQNo) return null;
    const parsed = parseInt(activeQNo, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }, [activeQNo]);

  const activeNavIndex = useMemo(() => {
    if (activeNumericNo === null || navItems.length === 0) return -1;
    const exact = navItems.findIndex(
      (item) => item.sectionId === activeSectionId && item.numericNo === activeNumericNo
    );
    if (exact >= 0) return exact;
    return navItems.findIndex((item) => item.numericNo === activeNumericNo);
  }, [navItems, activeSectionId, activeNumericNo]);

  // Questions indexed by page number for quick lookup during rendering
  const questionsByPage = useMemo(() => {
    const map = new Map<number, QuestionAnchor[]>();
    for (const sec of sections) {
      for (const q of sec.questions) {
        const list = map.get(q.page) || [];
        list.push(q);
        map.set(q.page, list);
      }
    }
    return map;
  }, [sections]);

  // Track current page, automatic section switching, and persist scroll position
  const handlePdfScroll = useCallback(() => {
    const pane = scrollPaneRef.current;
    if (!pane || pageSizes.length === 0) return;

    const scrollTop = pane.scrollTop;
    const viewportProbeY = scrollTop + pane.clientHeight * 0.25;

    // Locate page covering the upper-quarter reading probe line
    let detectedPage = 1;
    let yNormInPage = 0;
    for (let p = 1; p <= pageSizes.length; p++) {
      const el = pageWrapperRefs.current.get(p);
      if (!el) continue;
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;
      if (viewportProbeY >= top && viewportProbeY <= bottom + 20) {
        detectedPage = p;
        yNormInPage = Math.min(1, Math.max(0, (viewportProbeY - top) / Math.max(1, el.offsetHeight)));
        break;
      }
      if (top <= viewportProbeY) {
        detectedPage = p;
      }
    }

    currentYNormRef.current = yNormInPage;

    if (detectedPage !== currentPage) {
      setCurrentPage(detectedPage);
      setPageInput(String(detectedPage));
    }

    // Automatic Section Switching as user scrolls vertically through PDF
    // Pause briefly during programmatic question/section jumps so smooth scroll doesn't bounce activeSectionId
    if (
      autoFollow &&
      sections.length > 0 &&
      Date.now() >= programmaticScrollLockUntilRef.current
    ) {
      let matched = sections[0];
      for (const sec of sections) {
        if (
          detectedPage > sec.startPage ||
          (detectedPage === sec.startPage && yNormInPage >= Math.max(0, sec.startYNorm - 0.06))
        ) {
          matched = sec;
        } else {
          break;
        }
      }
      if (matched && matched.id !== activeSectionId) {
        setActiveSectionId(matched.id);
      }
    }

    // Debounce saving reading progress in IndexedDB
    if (scrollSaveTimerRef.current) {
      window.clearTimeout(scrollSaveTimerRef.current);
    }
    scrollSaveTimerRef.current = window.setTimeout(() => {
      updateDocumentMeta(docRecord.hash, {
        lastScrollPage: detectedPage,
        lastScrollY: Math.round(scrollTop),
        zoom,
      }).then((updated) => {
        if (updated) onUpdateDocument(updated);
      });
    }, 500);
  }, [
    pageSizes.length,
    currentPage,
    autoFollow,
    sections,
    activeSectionId,
    docRecord.hash,
    zoom,
    onUpdateDocument,
  ]);

  // Smooth jump to specific (page, yNorm) in left PDF pane
  const scrollToPageY = useCallback((pageNumber: number, yNorm = 0) => {
    const pane = scrollPaneRef.current;
    const el = pageWrapperRefs.current.get(pageNumber);
    if (!pane || !el) return;
    programmaticScrollLockUntilRef.current = Date.now() + 750;
    currentYNormRef.current = yNorm;
    const targetTop = Math.max(0, el.offsetTop + yNorm * el.offsetHeight - 28);
    pane.scrollTo({ top: targetTop, behavior: 'smooth' });
    setCurrentPage(pageNumber);
    setPageInput(String(pageNumber));
  }, []);

  // Canonical Question n navigation: links both PDF Question n and Answer Key n in one place
  const navigateToQuestion = useCallback(
    (sectionId: string, numericNo: number) => {
      const sec = sections.find((s) => s.id === sectionId) ?? sections[0];
      if (!sec) return;

      const qNoStr = String(numericNo);
      const ansInSec = sec.answers.find((a) => a.numericNo === numericNo);

      // Resolve target QuestionAnchor by canonical Question n
      let qAnchor = sec.questions.find((q) => q.numericNo === numericNo);
      if (!qAnchor && ansInSec?.linkedSectionId) {
        const linkedSec = sections.find((s) => s.id === ansInSec.linkedSectionId);
        qAnchor = linkedSec?.questions.find((q) => q.numericNo === numericNo);
      }
      if (!qAnchor) {
        const globalMatches: QuestionAnchor[] = [];
        for (const s of sections) {
          const hit = s.questions.find((q) => q.numericNo === numericNo);
          if (hit) globalMatches.push(hit);
        }
        if (globalMatches.length === 1) {
          qAnchor = globalMatches[0];
        }
      }

      // Resolve which section owns the Answer Key row for Question n
      const targetPanelSectionId = ansInSec
        ? sec.id
        : qAnchor?.linkedAnswerSectionId ?? sec.id;

      programmaticScrollLockUntilRef.current = Date.now() + 750;
      if (targetPanelSectionId !== activeSectionId) {
        setActiveSectionId(targetPanelSectionId);
      }
      setActiveQNo(qNoStr);

      if (qAnchor) {
        setActiveQuestionKey(`${qAnchor.page}:${qAnchor.qNo}`);
        scrollToPageY(qAnchor.page, qAnchor.yNorm);
        setFlashHighlight({ page: qAnchor.page, qNo: qAnchor.qNo, nonce: Date.now() });
      } else if (ansInSec?.linkedPage !== undefined) {
        setActiveQuestionKey(`${ansInSec.linkedPage}:${qNoStr}`);
        scrollToPageY(ansInSec.linkedPage, ansInSec.linkedYNorm ?? 0);
        setFlashHighlight({ page: ansInSec.linkedPage, qNo: qNoStr, nonce: Date.now() });
      } else {
        setActiveQuestionKey(null);
        scrollToPageY(sec.startPage, sec.startYNorm);
      }
    },
    [sections, activeSectionId, scrollToPageY]
  );

  // Right-to-Left Jump: Tap Answer Key row n -> scroll left PDF to Question n & flash highlight border
  const handleClickAnswerRow = useCallback(
    (entry: AnswerKeyEntry) => {
      navigateToQuestion(entry.sectionId ?? activeSectionId, entry.numericNo);
    },
    [navigateToQuestion, activeSectionId]
  );

  // Left-to-Right Highlight: Tap Question n marker on PDF -> switch to linked Answer Key section & center row n
  const handleSelectQuestionOnPage = useCallback(
    (anchor: QuestionAnchor) => {
      let targetSectionId = anchor.linkedAnswerSectionId;

      if (!targetSectionId) {
        const owningSection =
          sections.find((sec) => sec.id === anchor.sectionId) ??
          sections.find((sec) =>
            sec.questions.some((q) => q.page === anchor.page && q.numericNo === anchor.numericNo)
          );
        if (owningSection?.answers.some((a) => a.numericNo === anchor.numericNo)) {
          targetSectionId = owningSection.id;
        } else {
          const sectionsWithKey = sections.filter((sec) =>
            sec.answers.some((a) => a.numericNo === anchor.numericNo)
          );
          if (sectionsWithKey.length === 1) {
            targetSectionId = sectionsWithKey[0].id;
          } else {
            targetSectionId = owningSection?.id ?? activeSectionId;
          }
        }
      }

      programmaticScrollLockUntilRef.current = Date.now() + 500;
      if (targetSectionId && targetSectionId !== activeSectionId) {
        setActiveSectionId(targetSectionId);
      }
      const canonicalQNo = String(anchor.numericNo);
      setActiveQNo(canonicalQNo);
      setActiveQuestionKey(`${anchor.page}:${canonicalQNo}`);
      setFlashHighlight({ page: anchor.page, qNo: canonicalQNo, nonce: Date.now() });
      if (!isRightOpen) {
        setIsRightOpen(true);
      }
    },
    [sections, activeSectionId, isRightOpen]
  );

  // Unified Previous / Next Question stepping (supports buttons + J/K/↑/↓, seamless across sections)
  const stepQuestion = useCallback(
    (direction: 1 | -1) => {
      if (navItems.length === 0) return;

      let targetIdx: number;
      if (activeNavIndex >= 0) {
        targetIdx = activeNavIndex + direction;
        if (targetIdx < 0 || targetIdx >= navItems.length) return;
      } else {
        // Start from the question nearest to the current PDF viewport scroll position
        const currPos = currentPage + currentYNormRef.current;
        if (direction === 1) {
          const nextByPos = navItems.findIndex((item) => {
            const p = item.question?.page ?? item.answer?.linkedPage;
            const y = item.question?.yNorm ?? item.answer?.linkedYNorm ?? 0;
            return p !== undefined && p + y >= currPos + 0.015;
          });
          if (nextByPos >= 0) {
            targetIdx = nextByPos;
          } else {
            const firstInSec = navItems.findIndex((item) => item.sectionId === activeSectionId);
            targetIdx = firstInSec >= 0 ? firstInSec : 0;
          }
        } else {
          let prevByPos = -1;
          for (let i = navItems.length - 1; i >= 0; i--) {
            const item = navItems[i];
            const p = item.question?.page ?? item.answer?.linkedPage;
            const y = item.question?.yNorm ?? item.answer?.linkedYNorm ?? 0;
            if (p !== undefined && p + y <= currPos - 0.015) {
              prevByPos = i;
              break;
            }
          }
          if (prevByPos >= 0) {
            targetIdx = prevByPos;
          } else {
            const firstInSec = navItems.findIndex((item) => item.sectionId === activeSectionId);
            targetIdx = firstInSec > 0 ? firstInSec - 1 : 0;
          }
        }
      }

      const target = navItems[targetIdx];
      if (target) {
        navigateToQuestion(target.sectionId, target.numericNo);
      }
    },
    [navItems, activeNavIndex, currentPage, activeSectionId, navigateToQuestion]
  );

  const canPrevQuestion =
    navItems.length > 0 && (activeNavIndex === -1 ? true : activeNavIndex > 0);
  const canNextQuestion =
    navItems.length > 0 &&
    (activeNavIndex === -1 ? true : activeNavIndex < navItems.length - 1);

  const questionPositionLabel = useMemo(() => {
    if (navItems.length === 0) return '—';
    const secItems = navItems.filter((item) => item.sectionId === activeSectionId);
    if (activeNumericNo !== null) {
      const idxInSec = secItems.findIndex((item) => item.numericNo === activeNumericNo);
      if (idxInSec >= 0) {
        return `Q${activeNumericNo} · ${idxInSec + 1}/${secItems.length}`;
      }
      return `Q${activeNumericNo}`;
    }
    return secItems.length > 0 ? `${secItems.length} Qs` : `${navItems.length} Qs`;
  }, [navItems, activeSectionId, activeNumericNo]);

  // Manual Section Dropdown Selection
  const handleSelectSection = useCallback(
    (sectionId: string, manual: boolean) => {
      setActiveSectionId(sectionId);
      const sec = sections.find((s) => s.id === sectionId);
      if (sec && manual) {
        scrollToPageY(sec.startPage, sec.startYNorm);
      }
    },
    [sections, scrollToPageY]
  );

  // Pin a specific PDF page as manual Answer Key for the active section
  const handlePinAnswerPage = useCallback(
    async (sectionId: string, pageNumber: number) => {
      if (!pdfDoc || !parsedMap) return;
      const extracted = await extractAnswersFromPinnedPage(pdfDoc, pageNumber, calibration);

      const prevPins = manualPins[sectionId] || [];
      const nextPinsForSec = prevPins.includes(pageNumber)
        ? prevPins
        : [...prevPins, pageNumber];
      const nextManualPins = { ...manualPins, [sectionId]: nextPinsForSec };
      setManualPins(nextManualPins);

      const rawNextSections = parsedMap.sections.map((sec) => {
        if (sec.id !== sectionId) return sec;
        const mergedMap = new Map<number, AnswerKeyEntry>();
        for (const a of sec.answers) mergedMap.set(a.numericNo, a);
        for (const a of extracted) mergedMap.set(a.numericNo, { ...a, sectionId: sec.id });
        return {
          ...sec,
          answerKeyPage: pageNumber,
          isManualPin: true,
          answers: Array.from(mergedMap.values()).sort((a, b) => a.numericNo - b.numericNo),
        };
      });

      const nextSections = linkSectionQuestionsAndAnswers(rawNextSections);
      const nextParsedMap: ParsedDocumentMap = {
        ...parsedMap,
        sections: nextSections,
        totalAnswers: nextSections.reduce((sum, s) => sum + s.answers.length, 0),
      };
      setParsedMap(nextParsedMap);

      const updated = await updateDocumentMeta(docRecord.hash, {
        parsedMap: nextParsedMap,
        answerCount: nextParsedMap.totalAnswers,
        manualAnswerPages: nextManualPins,
      });
      if (updated) onUpdateDocument(updated);
    },
    [pdfDoc, parsedMap, manualPins, calibration, docRecord.hash, onUpdateDocument]
  );

  const handleUnpinAnswerPage = useCallback(
    async (sectionId: string, pageNumber: number) => {
      if (!parsedMap) return;
      const nextPinsForSec = (manualPins[sectionId] || []).filter((p) => p !== pageNumber);
      const nextManualPins = { ...manualPins, [sectionId]: nextPinsForSec };
      setManualPins(nextManualPins);

      const rawNextSections = parsedMap.sections.map((sec) => {
        if (sec.id !== sectionId) return sec;
        return {
          ...sec,
          answers: sec.answers.filter((a) => a.sourcePage !== pageNumber),
        };
      });
      const nextSections = linkSectionQuestionsAndAnswers(rawNextSections);
      const nextParsedMap: ParsedDocumentMap = {
        ...parsedMap,
        sections: nextSections,
        totalAnswers: nextSections.reduce((sum, s) => sum + s.answers.length, 0),
      };
      setParsedMap(nextParsedMap);

      const updated = await updateDocumentMeta(docRecord.hash, {
        parsedMap: nextParsedMap,
        answerCount: nextParsedMap.totalAnswers,
        manualAnswerPages: nextManualPins,
      });
      if (updated) onUpdateDocument(updated);
    },
    [parsedMap, manualPins, docRecord.hash, onUpdateDocument]
  );

  const reparseWithCalibration = useCallback(
    async (nextCalibration: SectionCalibrationProfile) => {
      if (!pdfDoc) return;
      setIsReparsing(true);
      try {
        const freshMap = await parsePdfQuestionBank(pdfDoc, undefined, nextCalibration);
        setParsedMap(freshMap);
        if (freshMap.sections[0]) setActiveSectionId(freshMap.sections[0].id);
        const updated = await updateDocumentMeta(docRecord.hash, {
          parsedMap: freshMap,
          sectionCount: freshMap.sections.length,
          answerCount: freshMap.totalAnswers,
          manualAnswerPages: {},
          calibration: nextCalibration,
        });
        setManualPins({});
        if (updated) onUpdateDocument(updated);
      } finally {
        setIsReparsing(false);
      }
    },
    [pdfDoc, docRecord.hash, onUpdateDocument]
  );

  const handleReparseDocument = useCallback(async () => {
    await reparseWithCalibration(calibration);
  }, [reparseWithCalibration, calibration]);

  const handleRegionSelected = useCallback(
    async (
      pageNumber: number,
      box: { x0: number; y0: number; x1: number; y1: number }
    ) => {
      if (!pdfDoc || !selectionRole) return;
      const role = selectionRole;
      setSelectionRole(null);

      const inspected = await inspectSelectedPdfRegion(pdfDoc, role, pageNumber, box);
      let nextCalibration: SectionCalibrationProfile;
      if (role === 'toc') {
        const filtered = calibration.tocRegions.filter((r) => r.page !== pageNumber);
        nextCalibration = {
          ...calibration,
          tocRegions: [...filtered, inspected].sort((a, b) => a.page - b.page),
        };
      } else if (role === 'title') {
        nextCalibration = { ...calibration, titleSample: inspected };
      } else if (role === 'answerKey') {
        nextCalibration = { ...calibration, answerKeySample: inspected };
      } else if (role === 'correctAnswer') {
        nextCalibration = { ...calibration, correctAnswerSample: inspected };
      } else {
        nextCalibration = { ...calibration, explanationSample: inspected };
      }

      setCalibration(nextCalibration);
      await reparseWithCalibration(nextCalibration);
    },
    [pdfDoc, selectionRole, calibration, reparseWithCalibration]
  );

  const handleClearCalibrationRole = useCallback(
    async (role: SelectionRole, page?: number) => {
      let nextCalibration: SectionCalibrationProfile;
      if (role === 'toc') {
        nextCalibration = {
          ...calibration,
          tocRegions:
            page !== undefined
              ? calibration.tocRegions.filter((r) => r.page !== page)
              : [],
        };
      } else if (role === 'title') {
        nextCalibration = { ...calibration, titleSample: undefined };
      } else if (role === 'answerKey') {
        nextCalibration = { ...calibration, answerKeySample: undefined };
      } else if (role === 'correctAnswer') {
        nextCalibration = { ...calibration, correctAnswerSample: undefined };
      } else {
        nextCalibration = { ...calibration, explanationSample: undefined };
      }

      setCalibration(nextCalibration);
      await reparseWithCalibration(nextCalibration);
    },
    [calibration, reparseWithCalibration]
  );

  // Save page annotations to IndexedDB
  const handleUpdateStrokes = useCallback(
    (pageNumber: number, nextStrokes: AnnotationStroke[]) => {
      setAnnotationsByPage((prev) => ({ ...prev, [pageNumber]: nextStrokes }));
      savePageAnnotations(docRecord.hash, pageNumber, nextStrokes).catch((err) =>
        console.warn('Failed to persist annotations:', err)
      );
    },
    [docRecord.hash]
  );

  const handleUndoPageStroke = useCallback(() => {
    const curr = annotationsByPage[currentPage] || [];
    if (curr.length === 0) return;
    handleUpdateStrokes(currentPage, curr.slice(0, -1));
  }, [annotationsByPage, currentPage, handleUpdateStrokes]);

  const handleClearPageStrokes = useCallback(() => {
    const curr = annotationsByPage[currentPage] || [];
    if (curr.length === 0) return;
    handleUpdateStrokes(currentPage, []);
  }, [annotationsByPage, currentPage, handleUpdateStrokes]);

  // Zoom controls
  const applyZoomValue = useCallback((next: number) => {
    const clamped = Math.min(3.0, Math.max(0.5, Number(next.toFixed(2))));
    setZoom(clamped);
  }, []);

  const adjustZoom = useCallback(
    (next: number) => {
      setAutoFitWidth(false);
      applyZoomValue(next);
    },
    [applyZoomValue]
  );

  const computeFitWidthZoom = useCallback(() => {
    const pane = scrollPaneRef.current;
    const baseWidth = pageSizes[currentPage - 1]?.width || 612;
    if (!pane) return;
    const horizontalPadding = window.innerWidth >= 640 ? 48 : 32;
    const avail = Math.max(200, pane.clientWidth - horizontalPadding);
    applyZoomValue(avail / baseWidth);
  }, [pageSizes, currentPage, applyZoomValue]);

  const handleToggleFitWidth = useCallback(() => {
    setAutoFitWidth((prev) => {
      const next = !prev;
      if (next) {
        computeFitWidthZoom();
      }
      return next;
    });
  }, [computeFitWidthZoom]);

  // Automatically refit PDF to screen/pane width whenever autoFitWidth is toggled ON
  useEffect(() => {
    if (!autoFitWidth) return;
    computeFitWidthZoom();

    const pane = scrollPaneRef.current;
    if (!pane || typeof ResizeObserver === 'undefined') return;

    const ro = new ResizeObserver(() => {
      computeFitWidthZoom();
    });
    ro.observe(pane);

    return () => ro.disconnect();
  }, [autoFitWidth, computeFitWidthZoom, isRightOpen]);

  // Two-finger Pinch-to-Zoom on iPadOS Safari
  const handleTouchStartPdf = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStateRef.current = {
        initialDist: Math.hypot(dx, dy),
        initialZoom: zoom,
      };
    }
  };

  const handleTouchMovePdf = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStateRef.current) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (pinchStateRef.current.initialDist > 10) {
        const ratio = dist / pinchStateRef.current.initialDist;
        adjustZoom(pinchStateRef.current.initialZoom * ratio);
      }
    }
  };

  const handleTouchEndPdf = () => {
    pinchStateRef.current = null;
  };

  // Trackpad Ctrl/Meta + Wheel zoom
  const handleWheelPdf = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.12 : -0.12;
      adjustZoom(zoom + delta);
    }
  };

  // Resizable Split Pane Divider (Mouse + Touch + Apple Pencil Pointer Events)
  const handleSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingSplit(true);
  };

  const handleSplitPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
    const clamped = Math.min(0.84, Math.max(0.45, ratio));
    setSplitRatio(clamped);
  };

  const handleSplitPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit) return;
    setIsDraggingSplit(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    onUpdateSettings({ defaultSplitRatio: Number(splitRatio.toFixed(2)) });
  };

  // Toggle spoiler single-row reveal
  const handleToggleRevealSingle = useCallback((keyId: string) => {
    setRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(keyId)) next.delete(keyId);
      else next.add(keyId);
      return next;
    });
  }, []);

  // Hardware Keyboard Shortcuts (active only when this Reader tab is visible)
  useEffect(() => {
    if (!isActiveTab) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key;

      if (key === 'j' || key === 'J' || key === 'ArrowDown') {
        if (navItems.length === 0) return;
        e.preventDefault();
        stepQuestion(1);
        return;
      }

      if (key === 'k' || key === 'K' || key === 'ArrowUp') {
        if (navItems.length === 0) return;
        e.preventDefault();
        stepQuestion(-1);
        return;
      }

      if (key === ' ') {
        e.preventDefault();
        onUpdateSettings({ spoilerMask: !settings.spoilerMask });
        return;
      }

      if (key === 'h' || key === 'H') {
        e.preventDefault();
        setIsRightOpen((v) => !v);
        return;
      }

      if (key === '+' || key === '=') {
        e.preventDefault();
        adjustZoom(zoom + 0.15);
        return;
      }

      if (key === '-') {
        e.preventDefault();
        adjustZoom(zoom - 0.15);
        return;
      }

      if (key === '0') {
        e.preventDefault();
        handleToggleFitWidth();
        return;
      }

      if (key === 'Escape' && selectionRole) {
        e.preventDefault();
        setSelectionRole(null);
        return;
      }

      if (key === '1') setTool('pan');
      if (key === '2') setTool('pen');
      if (key === '3') setTool('highlighter');
      if (key === '4') setTool('eraser');
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isActiveTab,
    selectionRole,
    navItems.length,
    stepQuestion,
    settings.spoilerMask,
    onUpdateSettings,
    zoom,
    adjustZoom,
    handleToggleFitWidth,
  ]);

  const handlePageJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const p = parseInt(pageInput, 10);
    if (!isNaN(p) && p >= 1 && p <= pageSizes.length) {
      scrollToPageY(p, 0);
    } else {
      setPageInput(String(currentPage));
    }
  };

  const currentPageStrokeCount = (annotationsByPage[currentPage] || []).length;

  return (
    <div
      ref={containerRef}
      className="flex-1 flex min-h-0 w-full overflow-hidden bg-[var(--bg-canvas)] relative"
    >
      {/* LEFT PANE (~70%, resizable): PDF Toolbar + Continuous Virtualized Vertical PDF Viewer */}
      <section
        className="h-full flex flex-col min-w-0 bg-[var(--bg-pdf-stage)]"
        style={{
          width: isRightOpen ? `${splitRatio * 100}%` : '100%',
        }}
        aria-label="PDF Reader"
      >
        {/* Reader Sub-Toolbar (44px) */}
        <div className="h-11 shrink-0 px-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
          {/* Page Jump + Zoom */}
          <div className="flex items-center gap-1.5 shrink-0">
            <form onSubmit={handlePageJumpSubmit} className="flex items-center gap-1">
              <span className="text-[11px] text-[var(--text-secondary)] hidden sm:inline">
                Page
              </span>
              <input
                type="text"
                inputMode="numeric"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={() => setPageInput(String(currentPage))}
                aria-label="Current page number"
                className="w-11 h-8 px-1.5 text-center text-xs font-mono-tabular bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)]"
              />
              <span className="text-xs font-mono-tabular text-[var(--text-muted)]">
                / {pageSizes.length || docRecord.pageCount}
              </span>
            </form>

            <div className="h-5 w-px bg-[var(--border-subtle)] mx-1" aria-hidden="true" />

            <button
              type="button"
              onClick={() => stepQuestion(-1)}
              disabled={!canPrevQuestion}
              aria-label="Previous question"
              title="Previous question (K / ↑)"
              className="w-8 h-8 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)] disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
            >
              <ChevronUp className="w-4 h-4" strokeWidth={2} />
            </button>
            <button
              type="button"
              onClick={() => stepQuestion(1)}
              disabled={!canNextQuestion}
              aria-label="Next question"
              title="Next question (J / ↓)"
              className="w-8 h-8 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)] disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
            >
              <ChevronDown className="w-4 h-4" strokeWidth={2} />
            </button>

            <div className="h-5 w-px bg-[var(--border-subtle)] mx-1" aria-hidden="true" />

            <button
              type="button"
              onClick={() => adjustZoom(zoom - 0.15)}
              aria-label="Zoom out"
              title="Zoom out (-)"
              className="w-8 h-8 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)] cursor-pointer"
            >
              <Minus className="w-4 h-4" strokeWidth={2} />
            </button>
            <span className="text-xs font-mono-tabular font-medium text-[var(--text-primary)] min-w-[44px] text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => adjustZoom(zoom + 0.15)}
              aria-label="Zoom in"
              title="Zoom in (+)"
              className="w-8 h-8 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)] cursor-pointer"
            >
              <Plus className="w-4 h-4" strokeWidth={2} />
            </button>
            <button
              type="button"
              onClick={handleToggleFitWidth}
              aria-pressed={autoFitWidth}
              aria-label="Toggle auto-fit page width"
              title={autoFitWidth ? 'Auto-fit width ON (0)' : 'Auto-fit width OFF (0)'}
              className={`h-8 px-2 text-xs font-medium border flex items-center gap-1 whitespace-nowrap transition-colors cursor-pointer ${
                autoFitWidth
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                  : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <Maximize2 className="w-3.5 h-3.5" strokeWidth={2} />
              <span className="hidden md:inline">Fit</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateSettings({ applyThemeToDocument: !settings.applyThemeToDocument })
              }
              aria-pressed={settings.applyThemeToDocument}
              aria-label="Toggle theme on PDF pages"
              title={
                settings.applyThemeToDocument
                  ? 'Document theme ON — click to keep original PDF colors and images'
                  : 'Document theme OFF — original PDF colors preserved (click to apply theme to pages)'
              }
              className={`h-8 px-2 text-xs font-medium border flex items-center gap-1 whitespace-nowrap transition-colors cursor-pointer ${
                settings.applyThemeToDocument
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                  : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <Contrast className="w-3.5 h-3.5" strokeWidth={2} />
              <span className="hidden lg:inline">Page Theme</span>
            </button>
          </div>

          {/* Apple Pencil / Freehand Annotation Tools */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setTool('pan')}
              aria-pressed={tool === 'pan'}
              title="Scroll & select questions (1)"
              className={`h-8 px-2.5 flex items-center gap-1 text-xs border transition-colors cursor-pointer ${
                tool === 'pan'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <Hand className="w-4 h-4" strokeWidth={2} />
            </button>

            <button
              type="button"
              onClick={() => setTool('pen')}
              aria-pressed={tool === 'pen'}
              title="Freehand pen / Apple Pencil (2)"
              className={`h-8 px-2.5 flex items-center gap-1 text-xs border transition-colors cursor-pointer ${
                tool === 'pen'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <PenTool className="w-4 h-4" strokeWidth={2} />
            </button>

            <button
              type="button"
              onClick={() => setTool('highlighter')}
              aria-pressed={tool === 'highlighter'}
              title="Highlighter (3)"
              className={`h-8 px-2.5 flex items-center gap-1 text-xs border transition-colors cursor-pointer ${
                tool === 'highlighter'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <Highlighter className="w-4 h-4" strokeWidth={2} />
            </button>

            <button
              type="button"
              onClick={() => setTool('eraser')}
              aria-pressed={tool === 'eraser'}
              title="Stroke eraser (4)"
              className={`h-8 px-2.5 flex items-center gap-1 text-xs border transition-colors cursor-pointer ${
                tool === 'eraser'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <Eraser className="w-4 h-4" strokeWidth={2} />
            </button>

            {/* Swatches for active ink tool */}
            {(tool === 'pen' || tool === 'highlighter') && (
              <div className="flex items-center gap-1.5 pl-1.5">
                {(tool === 'pen' ? PEN_COLORS : HIGHLIGHTER_COLORS).map((c) => {
                  const selected = (tool === 'pen' ? penColor : highlighterColor) === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() =>
                        tool === 'pen' ? setPenColor(c) : setHighlighterColor(c)
                      }
                      aria-label={`Select color ${c}`}
                      className={`w-5 h-5 border cursor-pointer transition-transform ${
                        selected
                          ? 'border-2 border-[var(--accent)] scale-110'
                          : 'border-[var(--border-strong)]/70 hover:border-[var(--border-strong)]'
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  );
                })}
              </div>
            )}

            {currentPageStrokeCount > 0 && (
              <>
                <div className="h-5 w-px bg-[var(--border-subtle)] mx-1" aria-hidden="true" />
                <button
                  type="button"
                  onClick={handleUndoPageStroke}
                  title={`Undo last stroke on page ${currentPage}`}
                  aria-label="Undo last stroke"
                  className="w-8 h-8 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)] cursor-pointer"
                >
                  <Undo2 className="w-4 h-4" strokeWidth={2} />
                </button>
                <button
                  type="button"
                  onClick={handleClearPageStrokes}
                  title={`Clear all annotations on page ${currentPage}`}
                  aria-label="Clear page annotations"
                  className="w-8 h-8 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] hover:border-[var(--danger)] cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" strokeWidth={2} />
                </button>
              </>
            )}

            {!isRightOpen && (
              <>
                <div className="h-5 w-px bg-[var(--border-subtle)] mx-1" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => setIsRightOpen(true)}
                  title="Show Answer Key pane (H)"
                  className="h-8 px-2.5 border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-semibold flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" strokeWidth={2} />
                  <span>Answer Key</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Continuous Vertical Scroll PDF Container */}
        <div
          ref={scrollPaneRef}
          onScroll={handlePdfScroll}
          onTouchStart={handleTouchStartPdf}
          onTouchMove={handleTouchMovePdf}
          onTouchEnd={handleTouchEndPdf}
          onWheel={handleWheelPdf}
          className="flex-1 min-h-0 overflow-auto p-4 sm:p-6 relative"
        >
          {isLoading ? (
            <div className="h-full flex items-center justify-center text-sm font-mono-tabular text-[var(--text-secondary)]">
              Loading PDF from IndexedDB...
            </div>
          ) : loadError ? (
            <div className="max-w-md mx-auto mt-12 border border-[var(--danger)] bg-[var(--danger-soft)] p-6 text-sm text-[var(--danger)]">
              <p className="font-display font-semibold mb-1">Could Not Open PDF</p>
              <p className="text-xs">{loadError}</p>
            </div>
          ) : (
            pdfDoc && (
              <div className="w-fit min-w-full flex flex-col items-center">
                {pageSizes.map((size, idx) => {
                  const pNum = idx + 1;
                  const renderedW = size.width * zoom;
                  const renderedH = size.height * zoom;
                  const shouldRender = renderedPages.has(pNum);

                  return (
                    <div
                      key={pNum}
                      data-page-slot={pNum}
                      ref={(el) => {
                        if (el) pageWrapperRefs.current.set(pNum, el);
                        else pageWrapperRefs.current.delete(pNum);
                      }}
                    >
                      <PdfPageCanvas
                        pdfDoc={pdfDoc}
                        pageNumber={pNum}
                        width={renderedW}
                        height={renderedH}
                        scale={zoom}
                        shouldRender={shouldRender}
                        questionsOnPage={questionsByPage.get(pNum) ?? []}
                        activeQuestionKey={activeQuestionKey}
                        flashHighlight={flashHighlight}
                        strokes={annotationsByPage[pNum] ?? []}
                        tool={tool}
                        penColor={penColor}
                        highlighterColor={highlighterColor}
                        pencilInstantInk={settings.pencilInstantInk}
                        suppressRasterWatermarks={Boolean(docRecord.watermarksRemoved)}
                        selectionRole={selectionRole}
                        onSelectQuestion={handleSelectQuestionOnPage}
                        onUpdateStrokes={handleUpdateStrokes}
                        onPageDimensions={handlePageDimensions}
                        onRegionSelected={handleRegionSelected}
                      />
                    </div>
                  );
                })}
              </div>
            )
          )}
        </div>
      </section>

      {/* RESIZE HANDLE (Touch + Mouse + Pencil Drag) */}
      {isRightOpen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize PDF and Answer Key panes"
          onPointerDown={handleSplitPointerDown}
          onPointerMove={handleSplitPointerMove}
          onPointerUp={handleSplitPointerUp}
          onPointerCancel={handleSplitPointerUp}
          className={`w-2.5 -mx-1 z-30 cursor-col-resize touch-none shrink-0 flex items-center justify-center group ${
            isDraggingSplit ? 'bg-[var(--accent)]/25' : 'hover:bg-[var(--accent)]/15'
          }`}
        >
          <div
            className={`w-[1px] h-full ${
              isDraggingSplit ? 'bg-[var(--accent)]' : 'bg-[var(--border-subtle)] group-hover:bg-[var(--accent)]'
            }`}
          />
        </div>
      )}

      {/* RIGHT PANE (~30%, collapsible & swipeable): Section-Aware Answer Key Panel */}
      {isRightOpen && (
        <div
          className="h-full min-w-[240px] shrink-0"
          style={{ width: `${(1 - splitRatio) * 100}%` }}
        >
          <AnswerKeyPanel
            sections={sections}
            activeSectionId={activeSectionId}
            autoFollowSection={autoFollow}
            totalPages={pageSizes.length || docRecord.pageCount}
            currentPage={currentPage}
            activeQNo={activeQNo}
            spoilerMask={settings.spoilerMask}
            revealedKeys={revealedKeys}
            pinnedPagesForSection={manualPins[activeSectionId] || []}
            calibration={calibration}
            selectionRole={selectionRole}
            isReparsing={isReparsing}
            onSelectSection={handleSelectSection}
            onToggleAutoFollow={() => setAutoFollow((v) => !v)}
            onToggleSpoilerMask={() =>
              onUpdateSettings({ spoilerMask: !settings.spoilerMask })
            }
            onToggleRevealSingle={handleToggleRevealSingle}
            onClickAnswerRow={handleClickAnswerRow}
            onPinAnswerPage={handlePinAnswerPage}
            onUnpinAnswerPage={handleUnpinAnswerPage}
            onStartSelectRole={setSelectionRole}
            onClearCalibrationRole={handleClearCalibrationRole}
            onReparseDocument={handleReparseDocument}
            onCollapsePane={() => setIsRightOpen(false)}
            canPrevQuestion={canPrevQuestion}
            canNextQuestion={canNextQuestion}
            questionPositionLabel={questionPositionLabel}
            onPrevQuestion={() => stepQuestion(-1)}
            onNextQuestion={() => stepQuestion(1)}
          />
        </div>
      )}
    </div>
  );
};
