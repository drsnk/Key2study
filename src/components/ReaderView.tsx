import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  Contrast,
  Eraser,
  Hand,
  Highlighter,
  Maximize2,
  Minus,
  PenTool,
  Plus,
  Scissors,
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
  ExplanationAnchor,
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
  const [autoFitWidth, setAutoFitWidth] = useState<boolean>(true);
  const [paneInnerWidth, setPaneInnerWidth] = useState<number>(0);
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
  const [activeExplanationKey, setActiveExplanationKey] = useState<string | null>(null);
  const [flashHighlight, setFlashHighlight] = useState<{
    page: number;
    qNo: string;
    kind?: 'question' | 'explanation';
    nonce: number;
  } | null>(null);
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());
  const [bookmarkedQuestions, setBookmarkedQuestions] = useState<string[]>(
    docRecord.bookmarkedQuestions ?? []
  );
  const [showBookmarksOnly, setShowBookmarksOnly] = useState<boolean>(false);
  const [bookmarkScope, setBookmarkScope] = useState<'all' | 'section'>('all');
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
  const [stylusDetected, setStylusDetected] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('keysplit_stylus_detected') === '1';
    } catch {
      return false;
    }
  });

  const markStylusDetected = useCallback(() => {
    setStylusDetected((prev) => {
      if (prev) return prev;
      try {
        sessionStorage.setItem('keysplit_stylus_detected', '1');
      } catch {
        // ignore storage errors
      }
      return true;
    });
  }, []);

  // Automatically detect Apple Pencil / stylus hover or touch anywhere in the reader
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        markStylusDetected();
      }
    };
    const onTouch = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i] as Touch & { touchType?: string };
        if (t.touchType === 'stylus') {
          markStylusDetected();
          break;
        }
      }
    };
    window.addEventListener('pointerdown', onPointer, { passive: true });
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('touchstart', onTouch, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('touchstart', onTouch);
    };
  }, [markStylusDetected]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollPaneRef = useRef<HTMLDivElement | null>(null);
  const pageWrapperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pinchStateRef = useRef<{ initialDist: number; initialZoom: number } | null>(null);
  const touchAxisLockRef = useRef<{
    startX: number;
    startY: number;
    startScrollLeft: number;
    axis: 'x' | 'y' | null;
    releasedAt: number;
  } | null>(null);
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

        // Fit width immediately on initial load (floored so renderedW never exceeds pane width by even 1px)
        if (scrollPaneRef.current) {
          const cs = window.getComputedStyle(scrollPaneRef.current);
          const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
          const avail = Math.max(200, Math.floor(scrollPaneRef.current.clientWidth - padX - 4));
          const fitScale = Math.min(3.0, Math.max(0.5, Math.floor((avail / vp1.width) * 100) / 100));
          setPaneInnerWidth(avail);
          setZoom(fitScale);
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

  const bookmarkedSet = useMemo(() => new Set(bookmarkedQuestions), [bookmarkedQuestions]);

  // Unified ordered list of navigable questions across all sections keyed by canonical Question n
  const allNavItems = useMemo(() => {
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

  // When Bookmarks view is open, Prev/Next and J/K step cleanly through bookmarked questions
  const navItems = useMemo(() => {
    if (!showBookmarksOnly) return allNavItems;
    return allNavItems.filter((item) => {
      if (!bookmarkedSet.has(`${item.sectionId}:${item.numericNo}`)) return false;
      if (bookmarkScope === 'section' && item.sectionId !== activeSectionId) return false;
      return true;
    });
  }, [allNavItems, showBookmarksOnly, bookmarkedSet, bookmarkScope, activeSectionId]);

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

  // Explanations indexed by page number for bidirectional Explanation <-> Question jump markers
  const explanationsByPage = useMemo(() => {
    const map = new Map<number, ExplanationAnchor[]>();
    for (const sec of sections) {
      for (const exp of sec.explanations ?? []) {
        const list = map.get(exp.page) || [];
        list.push(exp);
        map.set(exp.page, list);
      }
    }
    return map;
  }, [sections]);

  const cropTopFrac = settings.cropHeaderFooter
    ? Math.max(0, Math.min(0.25, (settings.cropTopPct ?? 7) / 100))
    : 0;
  const cropBottomFrac = settings.cropHeaderFooter
    ? Math.max(0, Math.min(0.25, (settings.cropBottomPct ?? 7) / 100))
    : 0;
  const visiblePageFrac = Math.max(0.5, 1 - cropTopFrac - cropBottomFrac);

  // Track current page, automatic section switching, and persist scroll position
  const handlePdfScroll = useCallback(() => {
    const pane = scrollPaneRef.current;
    if (!pane || pageSizes.length === 0) return;

    // Preserve horizontal stability when a zoomed-in vertical finger swipe is active (including momentum)
    const axisLock = touchAxisLockRef.current;
    if (axisLock?.axis === 'y') {
      if (axisLock.releasedAt === 0 || Date.now() - axisLock.releasedAt < 450) {
        if (Math.abs(pane.scrollLeft - axisLock.startScrollLeft) > 0.5) {
          pane.scrollLeft = axisLock.startScrollLeft;
        }
      } else {
        touchAxisLockRef.current = null;
      }
    }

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
        const relY = Math.min(1, Math.max(0, (viewportProbeY - top) / Math.max(1, el.offsetHeight)));
        yNormInPage = Math.min(1, Math.max(0, cropTopFrac + relY * visiblePageFrac));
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
    cropTopFrac,
    visiblePageFrac,
  ]);

  // Smooth jump to specific (page, yNorm) in left PDF pane
  const scrollToPageY = useCallback(
    (pageNumber: number, yNorm = 0) => {
      const pane = scrollPaneRef.current;
      const el = pageWrapperRefs.current.get(pageNumber);
      if (!pane || !el) return;
      programmaticScrollLockUntilRef.current = Date.now() + 750;
      currentYNormRef.current = yNorm;
      const croppedRelY = Math.min(1, Math.max(0, (yNorm - cropTopFrac) / visiblePageFrac));
      const targetTop = Math.max(0, el.offsetTop + croppedRelY * el.offsetHeight - 28);
      pane.scrollTo({ top: targetTop, behavior: 'smooth' });
      setCurrentPage(pageNumber);
      setPageInput(String(pageNumber));
    },
    [cropTopFrac, visiblePageFrac]
  );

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
      setActiveExplanationKey(null);

      if (qAnchor) {
        setActiveQuestionKey(`${qAnchor.page}:${qAnchor.qNo}`);
        scrollToPageY(qAnchor.page, qAnchor.yNorm);
        setFlashHighlight({
          page: qAnchor.page,
          qNo: qAnchor.qNo,
          kind: 'question',
          nonce: Date.now(),
        });
      } else if (ansInSec?.linkedPage !== undefined) {
        setActiveQuestionKey(`${ansInSec.linkedPage}:${qNoStr}`);
        scrollToPageY(ansInSec.linkedPage, ansInSec.linkedYNorm ?? 0);
        setFlashHighlight({
          page: ansInSec.linkedPage,
          qNo: qNoStr,
          kind: 'question',
          nonce: Date.now(),
        });
      } else {
        setActiveQuestionKey(null);
        scrollToPageY(sec.startPage, sec.startYNorm);
      }
    },
    [sections, activeSectionId, scrollToPageY]
  );

  // Canonical Explanation n navigation: resolves mapped ExplanationAnchor and scrolls PDF directly to it
  const navigateToExplanation = useCallback(
    (sectionId: string, numericNo: number) => {
      const sec = sections.find((s) => s.id === sectionId) ?? sections[0];
      if (!sec) return;

      const qNoStr = String(numericNo);
      const ansInSec = sec.answers.find((a) => a.numericNo === numericNo);
      const qInSec = sec.questions.find((q) => q.numericNo === numericNo);

      let expAnchor = sec.explanations?.find((e) => e.numericNo === numericNo);
      const targetExpSecId =
        ansInSec?.linkedExplanationSectionId ?? qInSec?.linkedExplanationSectionId;
      if (!expAnchor && targetExpSecId) {
        const linkedSec = sections.find((s) => s.id === targetExpSecId);
        expAnchor = linkedSec?.explanations?.find((e) => e.numericNo === numericNo);
      }
      if (!expAnchor) {
        const globalMatches: ExplanationAnchor[] = [];
        for (const s of sections) {
          const hit = s.explanations?.find((e) => e.numericNo === numericNo);
          if (hit) globalMatches.push(hit);
        }
        if (globalMatches.length === 1) {
          expAnchor = globalMatches[0];
        }
      }

      const targetPanelSectionId = ansInSec
        ? sec.id
        : qInSec?.linkedAnswerSectionId ?? sec.id;

      programmaticScrollLockUntilRef.current = Date.now() + 750;
      if (targetPanelSectionId !== activeSectionId) {
        setActiveSectionId(targetPanelSectionId);
      }
      setActiveQNo(qNoStr);
      setActiveQuestionKey(null);

      if (expAnchor) {
        setActiveExplanationKey(`${expAnchor.page}:${expAnchor.qNo}`);
        scrollToPageY(expAnchor.page, expAnchor.yNorm);
        setFlashHighlight({
          page: expAnchor.page,
          qNo: expAnchor.qNo,
          kind: 'explanation',
          nonce: Date.now(),
        });
      } else {
        const fallbackPage =
          ansInSec?.linkedExplanationPage ??
          qInSec?.linkedExplanationPage ??
          sec.explanationStartPage;
        const fallbackY =
          ansInSec?.linkedExplanationYNorm ?? qInSec?.linkedExplanationYNorm ?? 0;
        if (fallbackPage !== undefined) {
          setActiveExplanationKey(`${fallbackPage}:${qNoStr}`);
          scrollToPageY(fallbackPage, fallbackY);
          setFlashHighlight({
            page: fallbackPage,
            qNo: qNoStr,
            kind: 'explanation',
            nonce: Date.now(),
          });
        }
      }
    },
    [sections, activeSectionId, scrollToPageY]
  );

  // Right-to-Left Jump: Tap Answer Key row n -> scroll left PDF to Question n & flash highlight border
  const handleClickAnswerRow = useCallback(
    (entry: AnswerKeyEntry, sectionIdOverride?: string) => {
      navigateToQuestion(sectionIdOverride ?? entry.sectionId ?? activeSectionId, entry.numericNo);
    },
    [navigateToQuestion, activeSectionId]
  );

  // Right-to-Left Jump: Tap Exp button on Answer Key row n -> scroll left PDF to mapped Explanation n
  const handleClickExplanationRow = useCallback(
    (entry: AnswerKeyEntry, sectionIdOverride?: string) => {
      navigateToExplanation(
        sectionIdOverride ?? entry.sectionId ?? activeSectionId,
        entry.numericNo
      );
    },
    [navigateToExplanation, activeSectionId]
  );

  // Toggle question bookmark and persist per-document in IndexedDB
  const handleToggleBookmark = useCallback(
    (sectionId: string, numericNo: number) => {
      const key = `${sectionId}:${numericNo}`;
      setBookmarkedQuestions((prev) => {
        const exists = prev.includes(key);
        const next = exists ? prev.filter((k) => k !== key) : [...prev, key];
        updateDocumentMeta(docRecord.hash, { bookmarkedQuestions: next }).then((updated) => {
          if (updated) onUpdateDocument(updated);
        });
        return next;
      });
    },
    [docRecord.hash, onUpdateDocument]
  );

  // Hardware shortcut (B): Bookmark active question (or nearest visible question on current page)
  const toggleActiveQuestionBookmark = useCallback(() => {
    if (activeNumericNo !== null) {
      handleToggleBookmark(activeSectionId, activeNumericNo);
      return;
    }

    const currPos = currentPage + currentYNormRef.current;
    let best: { sectionId: string; numericNo: number; dist: number } | null = null;
    for (const sec of sections) {
      for (const q of sec.questions) {
        const dist = Math.abs(q.page + q.yNorm - currPos);
        if (!best || dist < best.dist) {
          best = {
            sectionId: q.linkedAnswerSectionId ?? q.sectionId ?? sec.id,
            numericNo: q.numericNo,
            dist,
          };
        }
      }
    }

    if (best) {
      handleToggleBookmark(best.sectionId, best.numericNo);
      setActiveSectionId(best.sectionId);
      setActiveQNo(String(best.numericNo));
    }
  }, [activeNumericNo, activeSectionId, currentPage, sections, handleToggleBookmark]);

  // Hardware shortcut (E): Toggle smoothly between the active Question n and its mapped Explanation n
  const toggleQuestionExplanation = useCallback(() => {
    if (activeNumericNo !== null) {
      if (activeExplanationKey) {
        navigateToQuestion(activeSectionId, activeNumericNo);
      } else {
        navigateToExplanation(activeSectionId, activeNumericNo);
      }
      return;
    }

    // No explicit active question yet: infer nearest visible Question or Explanation in viewport
    const currPos = currentPage + currentYNormRef.current;
    let bestExp: { sectionId: string; numericNo: number; dist: number } | null = null;
    let bestQ: { sectionId: string; numericNo: number; dist: number } | null = null;

    for (const sec of sections) {
      for (const exp of sec.explanations ?? []) {
        const dist = Math.abs(exp.page + exp.yNorm - currPos);
        if (!bestExp || dist < bestExp.dist) {
          bestExp = {
            sectionId: exp.linkedQuestionSectionId ?? exp.sectionId ?? sec.id,
            numericNo: exp.numericNo,
            dist,
          };
        }
      }
      for (const q of sec.questions) {
        if (q.linkedExplanationPage === undefined) continue;
        const dist = Math.abs(q.page + q.yNorm - currPos);
        if (!bestQ || dist < bestQ.dist) {
          bestQ = {
            sectionId: q.linkedExplanationSectionId ?? q.sectionId ?? sec.id,
            numericNo: q.numericNo,
            dist,
          };
        }
      }
    }

    if (bestExp && (!bestQ || bestExp.dist < bestQ.dist) && bestExp.dist < 1.5) {
      navigateToQuestion(bestExp.sectionId, bestExp.numericNo);
    } else if (bestQ) {
      navigateToExplanation(bestQ.sectionId, bestQ.numericNo);
    }
  }, [
    activeNumericNo,
    activeExplanationKey,
    activeSectionId,
    currentPage,
    sections,
    navigateToQuestion,
    navigateToExplanation,
  ]);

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
      setActiveExplanationKey(null);
      setActiveQuestionKey(`${anchor.page}:${canonicalQNo}`);
      setFlashHighlight({
        page: anchor.page,
        qNo: canonicalQNo,
        kind: 'question',
        nonce: Date.now(),
      });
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
    if (showBookmarksOnly) {
      if (navItems.length === 0) return '0 Saved';
      if (activeNavIndex >= 0) {
        return `Q${navItems[activeNavIndex].numericNo} · ${activeNavIndex + 1}/${navItems.length}`;
      }
      return `${navItems.length} Saved`;
    }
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
  }, [showBookmarksOnly, navItems, activeNavIndex, activeSectionId, activeNumericNo]);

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

  // Measure scroll pane inner content width (excluding padding + 4px border/subpixel buffer)
  const measurePaneInnerWidth = useCallback(() => {
    const pane = scrollPaneRef.current;
    if (!pane) return 0;
    const cs = window.getComputedStyle(pane);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    return Math.max(200, Math.floor(pane.clientWidth - padX - 4));
  }, []);

  const basePageWidth = pageSizes[0]?.width || 612;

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

  const computeFitWidthZoom = useCallback(
    (measuredAvail?: number) => {
      const avail = measuredAvail ?? measurePaneInnerWidth();
      if (avail <= 0) return;
      // Floor to 2 decimals so rendered width NEVER exceeds paneInnerWidth by even 1px
      const floored = Math.floor((avail / basePageWidth) * 100) / 100;
      const clamped = Math.min(3.0, Math.max(0.5, floored));
      setZoom(clamped);
    },
    [measurePaneInnerWidth, basePageWidth]
  );

  const handleToggleFitWidth = useCallback(() => {
    setAutoFitWidth((prev) => {
      const next = !prev;
      if (next) {
        const avail = measurePaneInnerWidth();
        if (avail > 0) setPaneInnerWidth(avail);
        computeFitWidthZoom(avail);
        if (scrollPaneRef.current) {
          scrollPaneRef.current.scrollLeft = 0;
        }
      }
      return next;
    });
  }, [measurePaneInnerWidth, computeFitWidthZoom]);

  // Continuously observe scroll pane width so Fit-to-Width and horizontal-overflow locking stay exact
  useEffect(() => {
    const pane = scrollPaneRef.current;
    if (!pane) return;

    const syncPaneWidth = () => {
      const avail = measurePaneInnerWidth();
      if (avail > 0) {
        setPaneInnerWidth((prev) => (prev === avail ? prev : avail));
        if (autoFitWidth) {
          computeFitWidthZoom(avail);
        }
      }
    };

    syncPaneWidth();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncPaneWidth);
    ro.observe(pane);

    return () => ro.disconnect();
  }, [autoFitWidth, measurePaneInnerWidth, computeFitWidthZoom, isRightOpen]);

  const maxRenderedWidth = useMemo(() => {
    if (autoFitWidth) return 0;
    let maxW = 0;
    for (const s of pageSizes) {
      const w = Math.floor(s.width * zoom);
      if (w > maxW) maxW = w;
    }
    return maxW;
  }, [autoFitWidth, pageSizes, zoom]);

  const allowHorizontalScroll =
    !autoFitWidth && paneInnerWidth > 0 && maxRenderedWidth > paneInnerWidth;

  // Ensure zero stale horizontal scroll offset whenever pages fit horizontally in the pane
  useEffect(() => {
    if (!allowHorizontalScroll && scrollPaneRef.current && scrollPaneRef.current.scrollLeft !== 0) {
      scrollPaneRef.current.scrollLeft = 0;
    }
  }, [allowHorizontalScroll]);

  // Two-finger Pinch-to-Zoom + single-finger vertical-scroll axis lock on iPadOS Safari
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const allowHorizontalScrollRef = useRef<boolean>(allowHorizontalScroll);
  allowHorizontalScrollRef.current = allowHorizontalScroll;

  useEffect(() => {
    const pane = scrollPaneRef.current;
    if (!pane) return;

    const getFingerTouches = (touches: TouchList) => {
      const fingers: Touch[] = [];
      let hasStylus = false;
      for (let i = 0; i < touches.length; i++) {
        const t = touches[i] as Touch & { touchType?: string };
        if (t.touchType === 'stylus') {
          hasStylus = true;
        } else {
          fingers.push(t);
        }
      }
      return { fingers, hasStylus };
    };

    const onTouchStart = (e: TouchEvent) => {
      const { fingers, hasStylus } = getFingerTouches(e.touches);
      if (hasStylus) {
        markStylusDetected();
        pinchStateRef.current = null;
        touchAxisLockRef.current = null;
        return;
      }
      if (fingers.length === 2) {
        const dx = fingers[0].clientX - fingers[1].clientX;
        const dy = fingers[0].clientY - fingers[1].clientY;
        pinchStateRef.current = {
          initialDist: Math.hypot(dx, dy),
          initialZoom: zoomRef.current,
        };
        touchAxisLockRef.current = null;
      } else if (fingers.length === 1) {
        pinchStateRef.current = null;
        touchAxisLockRef.current = {
          startX: fingers[0].clientX,
          startY: fingers[0].clientY,
          startScrollLeft: pane.scrollLeft,
          axis: allowHorizontalScrollRef.current ? null : 'y',
          releasedAt: 0,
        };
      } else {
        pinchStateRef.current = null;
        touchAxisLockRef.current = null;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const { fingers, hasStylus } = getFingerTouches(e.touches);
      if (hasStylus) {
        pinchStateRef.current = null;
        touchAxisLockRef.current = null;
        return;
      }
      if (fingers.length === 2 && pinchStateRef.current) {
        e.preventDefault();
        const dx = fingers[0].clientX - fingers[1].clientX;
        const dy = fingers[0].clientY - fingers[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (pinchStateRef.current.initialDist > 10) {
          const ratio = dist / pinchStateRef.current.initialDist;
          adjustZoom(pinchStateRef.current.initialZoom * ratio);
        }
        return;
      }
      if (fingers.length === 1 && touchAxisLockRef.current) {
        const lock = touchAxisLockRef.current;
        if (!allowHorizontalScrollRef.current) {
          lock.axis = 'y';
          if (pane.scrollLeft !== 0) pane.scrollLeft = 0;
          return;
        }
        if (lock.axis === null) {
          const dx = Math.abs(fingers[0].clientX - lock.startX);
          const dy = Math.abs(fingers[0].clientY - lock.startY);
          if (dx > 6 || dy > 6) {
            lock.axis = dy >= dx * 1.15 ? 'y' : 'x';
          }
        }
        if (lock.axis === 'y' && Math.abs(pane.scrollLeft - lock.startScrollLeft) > 0.5) {
          pane.scrollLeft = lock.startScrollLeft;
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const { fingers } = getFingerTouches(e.touches);
      if (fingers.length < 2) {
        pinchStateRef.current = null;
      }
      if (fingers.length === 0 && touchAxisLockRef.current) {
        touchAxisLockRef.current.releasedAt = Date.now();
      }
    };

    pane.addEventListener('touchstart', onTouchStart, { passive: true });
    pane.addEventListener('touchmove', onTouchMove, { passive: false });
    pane.addEventListener('touchend', onTouchEnd, { passive: true });
    pane.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      pane.removeEventListener('touchstart', onTouchStart);
      pane.removeEventListener('touchmove', onTouchMove);
      pane.removeEventListener('touchend', onTouchEnd);
      pane.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [adjustZoom, markStylusDetected]);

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

      if ((key === 'e' || key === 'E') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        toggleQuestionExplanation();
        return;
      }

      if ((key === 'b' || key === 'B') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        toggleActiveQuestionBookmark();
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
    toggleQuestionExplanation,
    toggleActiveQuestionBookmark,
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
        {/* Reader Sub-Toolbar (compact, zero-scroll, adapts cleanly to any pane width) */}
        <div className="min-h-11 shrink-0 px-2 py-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          {/* Page Jump + Zoom + View Toggles */}
          <div className="flex flex-wrap items-center gap-1">
            <form onSubmit={handlePageJumpSubmit} className="flex items-center gap-1">
              <input
                type="text"
                inputMode="numeric"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={() => setPageInput(String(currentPage))}
                aria-label="Current page number"
                title="Current page (enter page number to jump)"
                className="w-10 h-8 px-1 text-center text-xs font-mono-tabular bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)]"
              />
              <span className="text-[11px] font-mono-tabular text-[var(--text-muted)] whitespace-nowrap">
                /{pageSizes.length || docRecord.pageCount}
              </span>
            </form>

            <div className="h-4 w-px bg-[var(--border-subtle)] mx-0.5" aria-hidden="true" />

            <div className="flex items-center">
              <button
                type="button"
                onClick={() => adjustZoom(zoom - 0.15)}
                aria-label="Zoom out"
                title="Zoom out (-)"
                className="w-7 h-8 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)] cursor-pointer"
              >
                <Minus className="w-3.5 h-3.5" strokeWidth={2} />
              </button>
              <span className="text-[11px] font-mono-tabular font-medium text-[var(--text-primary)] min-w-[36px] text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => adjustZoom(zoom + 0.15)}
                aria-label="Zoom in"
                title="Zoom in (+)"
                className="w-7 h-8 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={2} />
              </button>
            </div>

            <button
              type="button"
              onClick={handleToggleFitWidth}
              aria-pressed={autoFitWidth}
              aria-label="Toggle auto-fit page width"
              title={autoFitWidth ? 'Auto-fit width ON (0)' : 'Auto-fit width OFF (0)'}
              className={`w-8 h-8 flex items-center justify-center border transition-colors cursor-pointer ${
                autoFitWidth
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <Maximize2 className="w-3.5 h-3.5" strokeWidth={2} />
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
              className={`w-8 h-8 flex items-center justify-center border transition-colors cursor-pointer ${
                settings.applyThemeToDocument
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <Contrast className="w-3.5 h-3.5" strokeWidth={2} />
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateSettings({ cropHeaderFooter: !settings.cropHeaderFooter })
              }
              aria-pressed={settings.cropHeaderFooter}
              aria-label="Toggle continuous sheet header and footer crop"
              title={
                settings.cropHeaderFooter
                  ? 'Continuous Sheet ON — headers & footers cropped (adjust margins in Settings)'
                  : 'Continuous Sheet OFF — click to crop page headers & footers for seamless flow'
              }
              className={`w-8 h-8 flex items-center justify-center border transition-colors cursor-pointer ${
                settings.cropHeaderFooter
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <Scissors className="w-3.5 h-3.5" strokeWidth={2} />
            </button>
          </div>

          {/* Apple Pencil / Freehand Annotation Tools */}
          <div className="flex flex-wrap items-center gap-1">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setTool('pan')}
                aria-pressed={tool === 'pan'}
                aria-label="Scroll and select questions"
                title="Scroll & select questions (1)"
                className={`w-8 h-8 flex items-center justify-center border transition-colors cursor-pointer ${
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
                aria-label="Freehand pen"
                title="Freehand pen / Apple Pencil (2)"
                className={`w-8 h-8 flex items-center justify-center border transition-colors cursor-pointer ${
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
                aria-label="Highlighter"
                title="Highlighter (3)"
                className={`w-8 h-8 flex items-center justify-center border transition-colors cursor-pointer ${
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
                aria-label="Stroke eraser"
                title="Stroke eraser (4)"
                className={`w-8 h-8 flex items-center justify-center border transition-colors cursor-pointer ${
                  tool === 'eraser'
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
                }`}
              >
                <Eraser className="w-4 h-4" strokeWidth={2} />
              </button>
            </div>

            {/* Swatches for active ink tool */}
            {(tool === 'pen' || tool === 'highlighter') && (
              <div className="flex items-center gap-1 pl-1">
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
                      className={`w-4 h-4 border cursor-pointer transition-transform ${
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
              <div className="flex items-center gap-0.5">
                <div className="h-4 w-px bg-[var(--border-subtle)] mx-0.5" aria-hidden="true" />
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
              </div>
            )}

            {!isRightOpen && (
              <button
                type="button"
                onClick={() => setIsRightOpen(true)}
                title="Show Answer Key pane (H)"
                className="h-8 px-2 border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-semibold flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Key</span>
              </button>
            )}
          </div>
        </div>

        {/* Continuous Vertical Scroll PDF Container */}
        <div
          ref={scrollPaneRef}
          onScroll={handlePdfScroll}
          onWheel={handleWheelPdf}
          style={{
            touchAction: allowHorizontalScroll ? 'pan-x pan-y pinch-zoom' : 'pan-y pinch-zoom',
          }}
          className={`flex-1 min-h-0 p-4 sm:p-6 relative overscroll-x-none ${
            allowHorizontalScroll ? 'overflow-auto' : 'overflow-y-auto overflow-x-hidden'
          }`}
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
              <div
                className={`${
                  allowHorizontalScroll ? 'w-fit min-w-full' : 'w-full'
                } flex flex-col items-center`}
              >
                {pageSizes.map((size, idx) => {
                  const pNum = idx + 1;
                  const rawW = Math.floor(size.width * zoom);
                  const renderedW =
                    autoFitWidth && paneInnerWidth > 0 ? Math.min(paneInnerWidth, rawW) : rawW;
                  const pageScale = renderedW / size.width;
                  const renderedH = Math.floor(size.height * pageScale);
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
                        scale={pageScale}
                        shouldRender={shouldRender}
                        questionsOnPage={questionsByPage.get(pNum) ?? []}
                        explanationsOnPage={explanationsByPage.get(pNum) ?? []}
                        activeQuestionKey={activeQuestionKey}
                        bookmarkedKeys={bookmarkedSet}
                        flashHighlight={flashHighlight}
                        strokes={annotationsByPage[pNum] ?? []}
                        tool={tool}
                        penColor={penColor}
                        highlighterColor={highlighterColor}
                        pencilInstantInk={settings.pencilInstantInk}
                        stylusDetected={stylusDetected}
                        suppressRasterWatermarks={Boolean(docRecord.watermarksRemoved)}
                        cropHeaderFooter={settings.cropHeaderFooter}
                        cropTopFrac={cropTopFrac}
                        cropBottomFrac={cropBottomFrac}
                        isFirstPage={pNum === 1}
                        isLastPage={pNum === pageSizes.length}
                        allowHorizontalScroll={allowHorizontalScroll}
                        selectionRole={selectionRole}
                        onSelectQuestion={handleSelectQuestionOnPage}
                        onStylusDetected={markStylusDetected}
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
            bookmarkedKeys={bookmarkedSet}
            showBookmarksOnly={showBookmarksOnly}
            bookmarkScope={bookmarkScope}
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
            onToggleBookmark={handleToggleBookmark}
            onToggleBookmarksOnly={() => setShowBookmarksOnly((v) => !v)}
            onChangeBookmarkScope={setBookmarkScope}
            onClickAnswerRow={handleClickAnswerRow}
            onClickExplanation={handleClickExplanationRow}
            activeTargetKind={
              activeExplanationKey ? 'explanation' : activeQuestionKey ? 'question' : null
            }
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
