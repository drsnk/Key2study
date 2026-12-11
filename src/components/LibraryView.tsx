import React, { useRef, useState } from 'react';
import { Eraser, FileUp, Plus, Search, Trash2, X } from 'lucide-react';
import { DocumentRecord, ImportProgress } from '../types';
import { formatBytes, formatTimestamp } from '../lib/storage';

interface LibraryViewProps {
  documents: DocumentRecord[];
  importProgress: ImportProgress | null;
  errorMessage: string | null;
  removeWatermarksOnImport: boolean;
  onToggleRemoveWatermarks: () => void;
  onDismissError: () => void;
  onImportFiles: (files: FileList | File[]) => void;
  onLoadSamplePdf: () => void;
  onOpenDocument: (hash: string) => void;
  onDeleteDocument: (hash: string) => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  documents,
  importProgress,
  errorMessage,
  removeWatermarksOnImport,
  onToggleRemoveWatermarks,
  onDismissError,
  onImportFiles,
  onLoadSamplePdf,
  onOpenDocument,
  onDeleteDocument,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmDeleteHash, setConfirmDeleteHash] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const filteredDocs = documents.filter((doc) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return doc.title.toLowerCase().includes(q) || doc.fileName.toLowerCase().includes(q);
  });

  const totalBytes = documents.reduce((acc, d) => acc + (d.fileSize || 0), 0);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onImportFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (files.length > 0) {
      onImportFiles(files);
    }
  };

  return (
    <main
      className="flex-1 overflow-y-auto bg-[var(--bg-canvas)] relative"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden multi-file PDF input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        onChange={handleFileChange}
        className="hidden"
        aria-hidden="true"
      />

      {/* Drag & drop overlay */}
      {isDragging && (
        <div className="fixed inset-0 top-11 z-50 bg-[var(--bg-canvas)]/95 border-2 border-dashed border-[var(--accent)] flex items-center justify-center pointer-events-none">
          <div className="text-center p-8">
            <FileUp className="w-9 h-9 mx-auto mb-3 text-[var(--accent)]" strokeWidth={1.5} />
            <p className="font-display text-lg font-semibold text-[var(--text-primary)]">
              Drop PDFs to Import
            </p>
          </div>
        </div>
      )}

      {/* Import progress banner */}
      {importProgress?.active && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-2.5">
          <div className="max-w-6xl mx-auto">
            <div className="flex items-center justify-between gap-4 text-xs mb-1.5">
              <span className="font-medium text-[var(--text-primary)] truncate">
                {importProgress.currentFileIndex}/{importProgress.totalFiles} · {importProgress.fileName}
              </span>
              <span className="font-mono-tabular text-[var(--text-secondary)] shrink-0">
                {importProgress.stage === 'hashing' && 'Hashing'}
                {importProgress.stage === 'cleaning' && 'Cleaning watermarks'}
                {importProgress.stage === 'storing' && 'Saving'}
                {importProgress.stage === 'parsing' && 'Indexing'}
                {importProgress.stage === 'done' && 'Done'} · {importProgress.percent}%
              </span>
            </div>
            <div className="w-full h-[2px] bg-[var(--border-subtle)] overflow-hidden">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-150"
                style={{ width: `${importProgress.percent}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Error banner */}
      {errorMessage && (
        <div className="border-b border-[var(--danger)] bg-[var(--danger-soft)] px-5 py-2.5">
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
            <p className="text-xs font-medium text-[var(--danger)]">{errorMessage}</p>
            <button
              type="button"
              onClick={onDismissError}
              className="w-8 h-8 flex items-center justify-center text-[var(--danger)] hover:opacity-75 cursor-pointer"
              aria-label="Dismiss error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <div className="max-w-6xl mx-auto px-5 py-6 pb-28">
        {/* Compact Library Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-6 border-b border-[var(--border-subtle)]">
          <div className="flex items-baseline gap-3">
            <h1 className="font-display text-xl font-bold tracking-tight text-[var(--text-primary)]">
              Library
            </h1>
            {documents.length > 0 && (
              <span className="text-xs font-mono-tabular text-[var(--text-muted)]">
                {documents.length} · {formatBytes(totalBytes)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
            {documents.length > 0 && (
              <div className="relative flex-1 sm:flex-initial sm:w-56">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search..."
                  aria-label="Filter documents"
                  className="w-full h-10 pl-8 pr-8 text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear filter"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              role="switch"
              aria-checked={removeWatermarksOnImport}
              onClick={onToggleRemoveWatermarks}
              title="Automatically strip watermarks when importing PDFs"
              className={`h-10 px-3 border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                removeWatermarksOnImport
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>De-watermark</span>
            </button>
          </div>
        </div>

        {/* Empty State */}
        {documents.length === 0 ? (
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 sm:p-10 max-w-xl">
            <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
              No PDFs imported
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-1.5 leading-relaxed">
              Drop Question Bank PDFs anywhere or import from Files. Everything stays offline on your
              device.
            </p>

            <div className="flex flex-wrap items-center gap-2.5 mt-5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={Boolean(importProgress?.active)}
                className="h-11 px-4 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-xs font-medium flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors disabled:opacity-50"
              >
                <FileUp className="w-4 h-4" />
                <span>Import PDFs</span>
              </button>
              <button
                type="button"
                onClick={onLoadSamplePdf}
                disabled={Boolean(importProgress?.active)}
                className="h-11 px-4 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-[var(--text-primary)] text-xs font-medium whitespace-nowrap cursor-pointer transition-colors disabled:opacity-50"
              >
                Try Sample PDF
              </button>
            </div>
          </div>
        ) : filteredDocs.length === 0 ? (
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-6 text-xs text-[var(--text-secondary)]">
            No documents match “{searchQuery}”.
          </div>
        ) : (
          /* Clean 2×3 Grid on iPad Landscape (3 columns), responsive on portrait */
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {filteredDocs.map((doc) => {
              const isConfirming = confirmDeleteHash === doc.hash;
              const progressPct =
                doc.pageCount > 0
                  ? Math.min(100, Math.round((doc.lastScrollPage / doc.pageCount) * 100))
                  : 0;

              return (
                <article
                  key={doc.hash}
                  className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] transition-colors flex flex-col justify-between min-h-[156px] relative group"
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (!isConfirming) onOpenDocument(doc.hash);
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && !isConfirming) {
                        e.preventDefault();
                        onOpenDocument(doc.hash);
                      }
                    }}
                    className="flex-1 p-4 flex flex-col justify-between cursor-pointer text-left"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)] leading-snug line-clamp-2">
                        {doc.title}
                      </h2>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteHash(isConfirming ? null : doc.hash);
                        }}
                        aria-label={`Remove ${doc.title}`}
                        title="Remove from local storage"
                        className="w-8 h-8 -mt-1 -mr-1 shrink-0 flex items-center justify-center text-[var(--text-secondary)] opacity-85 group-hover:opacity-100 focus:opacity-100 hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                      </button>
                    </div>

                    <div className="mt-5 pt-3 border-t border-[var(--border-subtle)]/70 space-y-1 font-mono-tabular text-[11px]">
                      <div className="flex items-center justify-between gap-2 text-[var(--text-secondary)]">
                        <span>
                          {doc.pageCount}p · {doc.sectionCount}{' '}
                          {doc.sectionCount === 1 ? 'sec' : 'secs'}
                        </span>
                        <span className="text-[var(--text-muted)]">{formatBytes(doc.fileSize)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[var(--text-muted)]">
                        <span>{formatTimestamp(doc.lastOpenedAt)}</span>
                        <span>
                          p.{doc.lastScrollPage}/{doc.pageCount}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Inline delete confirmation bar or 2px progress hairline */}
                  {isConfirming ? (
                    <div className="border-t border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-2 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[var(--danger)]">Remove?</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteHash(null)}
                          className="h-8 px-2.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteHash(null);
                            onDeleteDocument(doc.hash);
                          }}
                          className="h-8 px-2.5 bg-[var(--danger)] text-[var(--danger-fg)] text-xs font-semibold cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="w-full h-[2px] bg-[var(--border-subtle)]/60">
                      <div
                        className="h-full bg-[var(--accent)]"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating + Add/Import Button fixed bottom-right */}
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={Boolean(importProgress?.active)}
        aria-label="Import PDF files"
        title="Import PDF files"
        className="fixed bottom-6 right-6 z-30 w-14 h-14 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] border border-[var(--border-strong)] flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
      >
        <Plus className="w-7 h-7" strokeWidth={2} />
      </button>
    </main>
  );
};

