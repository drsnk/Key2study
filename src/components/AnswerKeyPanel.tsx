import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Eye,
  EyeOff,
  Link2,
  Pin,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  AnswerKeyEntry,
  ParsedSection,
  SectionCalibrationProfile,
  SelectionRole,
} from '../types';

interface AnswerKeyPanelProps {
  sections: ParsedSection[];
  activeSectionId: string;
  autoFollowSection: boolean;
  totalPages: number;
  currentPage: number;
  activeQNo: string | null;
  spoilerMask: boolean;
  revealedKeys: Set<string>;
  pinnedPagesForSection: number[];
  calibration: SectionCalibrationProfile;
  selectionRole: SelectionRole | null;
  isReparsing: boolean;
  onSelectSection: (sectionId: string, manual: boolean) => void;
  onToggleAutoFollow: () => void;
  onToggleSpoilerMask: () => void;
  onToggleRevealSingle: (keyId: string) => void;
  onClickAnswerRow: (entry: AnswerKeyEntry) => void;
  onPinAnswerPage: (sectionId: string, pageNumber: number) => Promise<void>;
  onUnpinAnswerPage: (sectionId: string, pageNumber: number) => void;
  onStartSelectRole: (role: SelectionRole | null) => void;
  onClearCalibrationRole: (role: SelectionRole, page?: number) => void;
  onReparseDocument: () => void;
  onCollapsePane: () => void;
  canPrevQuestion: boolean;
  canNextQuestion: boolean;
  questionPositionLabel: string;
  onPrevQuestion: () => void;
  onNextQuestion: () => void;
}

const ROLE_BUTTONS: Array<{ role: SelectionRole; label: string }> = [
  { role: 'toc', label: 'Contents' },
  { role: 'title', label: 'Title' },
  { role: 'answerKey', label: 'Key Table' },
  { role: 'correctAnswer', label: 'Correct Ans' },
  { role: 'explanation', label: 'Explanation' },
];

export const AnswerKeyPanel: React.FC<AnswerKeyPanelProps> = ({
  sections,
  activeSectionId,
  autoFollowSection,
  totalPages,
  currentPage,
  activeQNo,
  spoilerMask,
  revealedKeys,
  pinnedPagesForSection,
  calibration,
  selectionRole,
  isReparsing,
  onSelectSection,
  onToggleAutoFollow,
  onToggleSpoilerMask,
  onToggleRevealSingle,
  onClickAnswerRow,
  onPinAnswerPage,
  onUnpinAnswerPage,
  onStartSelectRole,
  onClearCalibrationRole,
  onReparseDocument,
  onCollapsePane,
  canPrevQuestion,
  canNextQuestion,
  questionPositionLabel,
  onPrevQuestion,
  onNextQuestion,
}) => {
  const [showPinDrawer, setShowPinDrawer] = useState(false);
  const [pinPageInput, setPinPageInput] = useState<string>(String(currentPage));
  const [pinStatus, setPinStatus] = useState<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const touchStartXRef = useRef<number | null>(null);

  const activeSection =
    sections.find((s) => s.id === activeSectionId) ?? sections[0] ?? null;

  // Keep pin page input helpful when drawer opens
  useEffect(() => {
    if (showPinDrawer) {
      setPinPageInput(String(currentPage));
      setPinStatus(null);
    }
  }, [showPinDrawer, currentPage]);

  // Smoothly scroll and center the active Answer Key row when user clicks a question on the PDF or steps with Prev/Next
  useEffect(() => {
    if (!activeQNo || !activeSection) return;
    const canonicalNo = String(parseInt(activeQNo, 10) || activeQNo);
    const key = `${activeSection.id}:${canonicalNo}`;
    const rowEl = rowRefs.current.get(key);
    if (rowEl) {
      rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeQNo, activeSection]);

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSection) return;
    const p = parseInt(pinPageInput, 10);
    if (isNaN(p) || p < 1 || p > totalPages) {
      setPinStatus(`Enter a page between 1 and ${totalPages}.`);
      return;
    }
    setPinStatus('Extracting answer key table...');
    await onPinAnswerPage(activeSection.id, p);
    setPinStatus(`Pinned page ${p}.`);
  };

  // Horizontal swipe-right gesture on header to collapse right pane cleanly on iPad
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchStartXRef.current = e.touches[0].clientX;
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartXRef.current === null) return;
    const dx = e.changedTouches[0].clientX - touchStartXRef.current;
    touchStartXRef.current = null;
    if (dx > 75) {
      onCollapsePane();
    }
  };

  const questionMap = new Map(
    (activeSection?.questions ?? []).map((q) => [q.numericNo, q])
  );

  return (
    <aside
      className="h-full flex flex-col bg-[var(--bg-canvas)] border-l border-[var(--border-subtle)] select-none min-w-0"
      aria-label="Synchronized Answer Key"
    >
      {/* Top Toolbar (44px) */}
      <div
        className="h-11 shrink-0 px-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-1"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-display text-xs font-bold text-[var(--text-primary)] whitespace-nowrap">
            Answer Key
          </span>
          {activeSection && (
            <span className="text-[11px] font-mono-tabular text-[var(--text-muted)] whitespace-nowrap">
              · {activeSection.answers.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={onToggleAutoFollow}
            title={
              autoFollowSection
                ? 'Auto-switching sections as you scroll PDF (click to lock)'
                : 'Section locked (click to auto-follow PDF scroll)'
            }
            aria-pressed={autoFollowSection}
            className={`h-9 px-2 text-xs font-medium flex items-center gap-1 border transition-colors cursor-pointer ${
              autoFollowSection
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
            }`}
          >
            <Link2 className="w-4 h-4" strokeWidth={2} />
            <span className="hidden xl:inline">{autoFollowSection ? 'Sync' : 'Locked'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleSpoilerMask}
            title={spoilerMask ? 'Reveal answers (Space)' : 'Mask answers (Space)'}
            aria-pressed={spoilerMask}
            className={`w-9 h-9 flex items-center justify-center border transition-colors cursor-pointer ${
              spoilerMask
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
            }`}
          >
            {spoilerMask ? (
              <EyeOff className="w-4 h-4" strokeWidth={2} />
            ) : (
              <Eye className="w-4 h-4" strokeWidth={2} />
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowPinDrawer((v) => !v)}
            title="Pin a PDF page as manual Answer Key"
            aria-expanded={showPinDrawer}
            className={`w-9 h-9 flex items-center justify-center border transition-colors cursor-pointer ${
              showPinDrawer || pinnedPagesForSection.length > 0
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
            }`}
          >
            <Pin className="w-4 h-4" strokeWidth={2} />
          </button>

          <button
            type="button"
            onClick={onCollapsePane}
            title="Hide Answer Key pane (H)"
            aria-label="Hide Answer Key pane"
            className="w-9 h-9 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)] cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" strokeWidth={2} />
          </button>
        </div>
      </div>

      {/* Section Dropdown Selector */}
      <div className="p-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] shrink-0">
        <label htmlFor="section-selector" className="sr-only">
          Select Question Bank Section
        </label>
        <select
          id="section-selector"
          value={activeSection?.id ?? ''}
          onChange={(e) => onSelectSection(e.target.value, true)}
          className="w-full h-11 px-3 text-xs font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)] cursor-pointer truncate"
        >
          {sections.map((sec, idx) => (
            <option key={sec.id} value={sec.id}>
              {idx + 1}. {sec.title} (pp. {sec.startPage}–{sec.endPage})
            </option>
          ))}
        </select>

        {activeSection && (
          <div className="flex items-center justify-between gap-2 mt-2 text-[11px] font-mono-tabular text-[var(--text-muted)]">
            <span>
              pp. {activeSection.startPage}–{activeSection.endPage} ·{' '}
              {activeSection.questions.length} Qs
            </span>
            {activeSection.answerKeyPage && (
              <span>Key p. {activeSection.answerKeyPage}</span>
            )}
          </div>
        )}
      </div>

      {/* Manual Pin Page Drawer */}
      {showPinDrawer && activeSection && (
        <div className="p-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-display font-semibold text-[var(--text-primary)]">
              Pin Manual Answer Key Page
            </span>
            <button
              type="button"
              onClick={() => setShowPinDrawer(false)}
              className="w-7 h-7 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              aria-label="Close pin drawer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <form onSubmit={handlePinSubmit} className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={totalPages}
              value={pinPageInput}
              onChange={(e) => setPinPageInput(e.target.value)}
              aria-label="PDF page number containing answer key"
              placeholder={`1–${totalPages}`}
              className="flex-1 h-10 px-2.5 text-xs font-mono-tabular bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              className="h-10 px-3 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              Pin Page
            </button>
          </form>

          {pinnedPagesForSection.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {pinnedPagesForSection.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onUnpinAnswerPage(activeSection.id, p)}
                  title="Remove pinned answer key page"
                  className="h-7 px-2 text-[11px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                >
                  <span>p. {p}</span>
                  <X className="w-3 h-3" />
                </button>
              ))}
            </div>
          )}

          {/* Select PDF Regions for TOC / Title / Answer Key / Explanation Detection */}
          <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-display font-semibold text-[var(--text-primary)]">
                Select Sections in PDF
              </span>
              {selectionRole && (
                <button
                  type="button"
                  onClick={() => onStartSelectRole(null)}
                  className="text-[11px] text-[var(--danger)] hover:underline cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {ROLE_BUTTONS.map(({ role, label }) => {
                const isPicking = selectionRole === role;
                const isSet =
                  role === 'toc'
                    ? calibration.tocRegions.length > 0
                    : role === 'title'
                    ? Boolean(calibration.titleSample)
                    : role === 'answerKey'
                    ? Boolean(calibration.answerKeySample)
                    : role === 'correctAnswer'
                    ? Boolean(calibration.correctAnswerSample)
                    : Boolean(calibration.explanationSample);

                return (
                  <button
                    key={role}
                    type="button"
                    onClick={() => onStartSelectRole(isPicking ? null : role)}
                    className={`h-9 px-2 text-xs font-medium border flex items-center justify-between gap-1 transition-colors cursor-pointer ${
                      role === 'explanation' ? 'col-span-2' : ''
                    } ${
                      isPicking
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                        : isSet
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span className="truncate">{label}</span>
                    {role === 'toc' && calibration.tocRegions.length > 0 && (
                      <span className="font-mono-tabular text-[10px]">
                        ({calibration.tocRegions.length})
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {selectionRole && (
              <p className="text-[11px] text-[var(--accent)] leading-snug">
                Drag or tap on the PDF page to mark{' '}
                {selectionRole === 'toc'
                  ? 'Table of Contents'
                  : selectionRole === 'title'
                  ? 'a Section Title'
                  : selectionRole === 'answerKey'
                  ? 'an Answer Key / Q & Correct Ans Table'
                  : selectionRole === 'correctAnswer'
                  ? 'a Correct Answer Indicator (e.g. Correct Answer: B)'
                  : 'where Explanations start'}
                .
              </p>
            )}

            {(calibration.tocRegions.length > 0 ||
              calibration.titleSample ||
              calibration.answerKeySample ||
              calibration.correctAnswerSample ||
              calibration.explanationSample) && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {calibration.tocRegions.map((r) => (
                  <button
                    key={`toc-${r.page}`}
                    type="button"
                    onClick={() => onClearCalibrationRole('toc', r.page)}
                    title={r.sampleText}
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>TOC p.{r.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                ))}
                {calibration.titleSample && (
                  <button
                    type="button"
                    onClick={() => onClearCalibrationRole('title')}
                    title={calibration.titleSample.sampleText}
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>Title p.{calibration.titleSample.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {calibration.answerKeySample && (
                  <button
                    type="button"
                    onClick={() => onClearCalibrationRole('answerKey')}
                    title={calibration.answerKeySample.sampleText}
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>Key p.{calibration.answerKeySample.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {calibration.correctAnswerSample && (
                  <button
                    type="button"
                    onClick={() => onClearCalibrationRole('correctAnswer')}
                    title={
                      calibration.correctAnswerSample.indicatorPhrase ||
                      calibration.correctAnswerSample.sampleText
                    }
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>Ans p.{calibration.correctAnswerSample.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {calibration.explanationSample && (
                  <button
                    type="button"
                    onClick={() => onClearCalibrationRole('explanation')}
                    title={calibration.explanationSample.sampleText}
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>Expl p.{calibration.explanationSample.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
            <span className="text-[11px] text-[var(--text-secondary)]">
              {pinStatus || 'Matches TOC titles & keys per section.'}
            </span>
            <button
              type="button"
              onClick={onReparseDocument}
              disabled={isReparsing}
              className="text-[11px] font-medium text-[var(--accent)] hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isReparsing ? 'animate-spin' : ''}`} />
              <span>Re-index PDF</span>
            </button>
          </div>
        </div>
      )}

      {/* Two-Column Table: Q. No. | Ans */}
      <div className="flex-1 overflow-y-auto">
        {!activeSection || activeSection.answers.length === 0 ? (
          <div className="p-5 text-xs text-[var(--text-secondary)] space-y-3">
            <p className="font-display font-semibold text-[var(--text-primary)]">
              No Answer Key Table Detected
            </p>
            <p className="leading-relaxed">
              No structured two-column Answer Key table was found inside this section. If the key
              is at the back of the book, pin that PDF page below.
            </p>
            <button
              type="button"
              onClick={() => setShowPinDrawer(true)}
              className="h-10 px-3.5 border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] text-xs font-medium cursor-pointer"
            >
              Pin an Answer Key Page
            </button>
          </div>
        ) : (
          <table className="w-full border-collapse table-fixed">
            <thead className="sticky top-0 z-10 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)]">
              <tr>
                <th
                  scope="col"
                  className="w-1/2 py-2.5 px-3 text-left text-xs font-mono-tabular font-semibold text-[var(--text-secondary)] border-r border-[var(--border-subtle)]"
                >
                  Q. No.
                </th>
                <th
                  scope="col"
                  className="w-1/2 py-2.5 px-3 text-left text-xs font-mono-tabular font-semibold text-[var(--text-secondary)]"
                >
                  Ans
                </th>
              </tr>
            </thead>
            <tbody>
              {activeSection.answers.map((entry) => {
                const canonicalQNo = String(entry.numericNo);
                const rowKey = `${activeSection.id}:${canonicalQNo}`;
                const isActive =
                  activeQNo !== null && String(parseInt(activeQNo, 10) || activeQNo) === canonicalQNo;
                const isRevealed = !spoilerMask || revealedKeys.has(rowKey);
                const linkedQuestionPage =
                  questionMap.get(entry.numericNo)?.page ?? entry.linkedPage;

                return (
                  <tr
                    key={rowKey}
                    ref={(el) => {
                      if (el) rowRefs.current.set(rowKey, el);
                      else rowRefs.current.delete(rowKey);
                    }}
                    onClick={() => onClickAnswerRow(entry)}
                    className={`border-b border-[var(--border-subtle)] transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                    }`}
                  >
                    <td className="py-3 px-3 text-sm font-mono-tabular font-medium border-r border-[var(--border-subtle)]">
                      <div className="flex items-center justify-between gap-1">
                        <span>{canonicalQNo}</span>
                        {linkedQuestionPage !== undefined && (
                          <span
                            className={`text-[11px] ${
                              isActive
                                ? 'text-[var(--accent)] font-medium'
                                : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            p.{linkedQuestionPage}
                          </span>
                        )}
                      </div>
                    </td>
                    <td
                      className="py-3 px-3 text-sm font-mono-tabular font-bold"
                      onClick={(e) => {
                        if (spoilerMask) {
                          e.stopPropagation();
                          onToggleRevealSingle(rowKey);
                        }
                      }}
                      title={
                        spoilerMask
                          ? isRevealed
                            ? 'Tap to hide answer'
                            : 'Tap to reveal answer'
                          : `Jump to Question ${canonicalQNo}`
                      }
                    >
                      <span
                        className={`inline-block min-w-[2ch] ${
                          isRevealed ? 'spoiler-revealed' : 'spoiler-masked'
                        }`}
                      >
                        {entry.answer}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Bottom Question Stepper Bar (44px touch targets) */}
      <div className="h-11 shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-stretch">
        <button
          type="button"
          onClick={onPrevQuestion}
          disabled={!canPrevQuestion}
          aria-label="Previous question"
          title="Previous question (K / ↑)"
          className="h-full px-3 flex items-center justify-center gap-1 text-xs font-medium text-[var(--text-primary)] border-r border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 disabled:pointer-events-none cursor-pointer"
        >
          <ChevronUp className="w-4 h-4" strokeWidth={2} />
          <span>Prev</span>
        </button>

        <div className="flex-1 min-w-0 px-2 flex items-center justify-center text-xs font-mono-tabular font-medium text-[var(--text-primary)] truncate">
          {questionPositionLabel}
        </div>

        <button
          type="button"
          onClick={onNextQuestion}
          disabled={!canNextQuestion}
          aria-label="Next question"
          title="Next question (J / ↓)"
          className="h-full px-3 flex items-center justify-center gap-1 text-xs font-medium text-[var(--text-primary)] border-l border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 disabled:pointer-events-none cursor-pointer"
        >
          <span>Next</span>
          <ChevronDown className="w-4 h-4" strokeWidth={2} />
        </button>
      </div>
    </aside>
  );
};
