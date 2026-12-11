import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  HardDrive,
  Keyboard,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  clearAllStorage,
  exportBackupJson,
  formatBytes,
  getStorageStats,
  importBackupJson,
} from '../lib/storage';
import { AppSettings, BackupPayload, ThemeMode } from '../types';

interface SettingsViewProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onShowOnboarding: () => void;
  onDataChanged: () => Promise<void>;
  onAllDataCleared: () => void;
}

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  swatchBg: string;
  swatchFg: string;
  detail: string;
}> = [
  {
    id: 'light',
    label: 'Light',
    swatchBg: '#f5f2eb',
    swatchFg: '#1a1714',
    detail: 'Soft matte daylight paper with crisp ink contrast',
  },
  {
    id: 'dark',
    label: 'Dark',
    swatchBg: '#181a1f',
    swatchFg: '#edf0f5',
    detail: 'Low-glare charcoal slate with high-legibility controls',
  },
  {
    id: 'amoled',
    label: 'Pure AMOLED Black',
    swatchBg: '#000000',
    swatchFg: '#eef1f6',
    detail: 'True #000000 OLED canvas with crisp borders and text',
  },
  {
    id: 'warm',
    label: 'Warm Night',
    swatchBg: '#1b1612',
    swatchFg: '#f2e6d6',
    detail: 'Low-blue-light amber canvas for comfortable night study',
  },
];

const SHORTCUTS: Array<{ keys: string; description: string }> = [
  { keys: 'J / ↓', description: 'Step to next question in current section' },
  { keys: 'K / ↑', description: 'Step to previous question in current section' },
  { keys: 'Space', description: 'Hide or reveal Answer Key letters (Spoiler Mask)' },
  { keys: 'H', description: 'Collapse or expand the Answer Key pane' },
  { keys: 'L', description: 'Open the Document Library' },
  { keys: '[ / ] or Alt + ← / →', description: 'Switch to previous or next open tab' },
  { keys: '+ / -', description: 'Zoom PDF canvas in or out' },
  { keys: '0', description: 'Toggle automatic fit-to-screen width' },
  { keys: '1 / 2 / 3 / 4', description: 'Switch tool: Scroll, Pen, Highlighter, Eraser' },
  { keys: 'Esc', description: 'Close onboarding dialog' },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onShowOnboarding,
  onDataChanged,
  onAllDataCleared,
}) => {
  const [stats, setStats] = useState<{
    documentCount: number;
    totalPdfBytes: number;
    annotatedPagesCount: number;
    totalStrokesCount: number;
    quotaBytes: number | null;
    usageBytes: number | null;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const importInputRef = useRef<HTMLInputElement>(null);

  const refreshStats = async () => {
    const s = await getStorageStats();
    setStats(s);
  };

  useEffect(() => {
    refreshStats();
  }, []);

  const handleExportBackup = async () => {
    try {
      const payload = await exportBackupJson(settings);
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      try {
        const a = document.createElement('a');
        const dateTag = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = `key-to-study-backup-${dateTag}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } finally {
        // Immediately revoke temporary Blob URL to avoid Safari memory retention
        URL.revokeObjectURL(url);
      }
      setStatusTone('neutral');
      setStatusMessage(
        `Exported mappings for ${payload.documents.length} documents and ${payload.annotations.length} annotated pages.`
      );
    } catch (err) {
      setStatusTone('error');
      setStatusMessage(err instanceof Error ? err.message : 'Failed to export backup.');
    }
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BackupPayload;
      const result = await importBackupJson(parsed);
      if (result.settings) {
        onUpdateSettings(result.settings);
      }
      await onDataChanged();
      await refreshStats();
      setStatusTone('neutral');
      setStatusMessage(
        `Restored ${result.updatedDocs} matched document mappings and ${result.restoredAnnotations} annotated pages.`
      );
    } catch (err) {
      setStatusTone('error');
      setStatusMessage(err instanceof Error ? err.message : 'Invalid JSON backup file.');
    }
  };

  const handleClearAll = async () => {
    await clearAllStorage();
    setConfirmClearAll(false);
    onAllDataCleared();
    await refreshStats();
    setStatusTone('neutral');
    setStatusMessage('Cleared all local PDFs, parsed indices, and annotations from IndexedDB.');
  };

  const usedBytes = stats?.usageBytes ?? stats?.totalPdfBytes ?? 0;
  const quotaPct =
    stats?.quotaBytes && stats.quotaBytes > 0
      ? Math.min(100, Math.max(1, (usedBytes / stats.quotaBytes) * 100))
      : 0;

  return (
    <main className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleImportBackupFile}
        className="hidden"
        aria-hidden="true"
      />

      <div className="max-w-5xl mx-auto px-6 py-8 pb-16 space-y-10">
        {/* Header */}
        <div className="pb-6 border-b border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl font-bold tracking-tight text-[var(--text-primary)]">
              Settings &amp; Storage Manager
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-2">
              Configure display themes, study controls, hardware shortcuts, and offline IndexedDB
              storage.
            </p>
          </div>
          <button
            type="button"
            onClick={onShowOnboarding}
            className="h-11 px-4 border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-xs font-medium text-[var(--text-primary)] flex items-center gap-2 whitespace-nowrap self-start sm:self-auto cursor-pointer"
          >
            <BookOpen className="w-4 h-4" />
            <span>Show Onboarding</span>
          </button>
        </div>

        {/* Section 1: Theme Selector */}
        <section aria-labelledby="settings-theme-heading" className="space-y-4">
          <h2
            id="settings-theme-heading"
            className="font-display text-lg font-semibold text-[var(--text-primary)]"
          >
            01. Display Theme
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {THEME_OPTIONS.map((opt) => {
              const isSelected = settings.theme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateSettings({ theme: opt.id })}
                  aria-pressed={isSelected}
                  className={`p-4 text-left border transition-colors cursor-pointer flex flex-col justify-between gap-4 ${
                    isSelected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display text-sm font-semibold text-[var(--text-primary)]">
                      {opt.label}
                    </span>
                    <span
                      className="w-7 h-5 border border-[var(--border-strong)] inline-block shrink-0"
                      style={{ backgroundColor: opt.swatchBg }}
                      aria-hidden="true"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                    <span>{opt.detail}</span>
                    {isSelected && (
                      <span className="font-mono-tabular font-semibold text-[var(--accent)] shrink-0">
                        Active
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Document Theme Toggle (OFF by default to preserve PDF images) */}
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                Apply Theme to PDF Document
              </p>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Off by default so photos, diagrams, and clinical images keep their original colors.
                Turn on to tint or invert PDF pages to match the selected theme.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.applyThemeToDocument}
              onClick={() =>
                onUpdateSettings({ applyThemeToDocument: !settings.applyThemeToDocument })
              }
              className={`h-10 min-w-[76px] px-3 border text-xs font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                settings.applyThemeToDocument
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                  : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
              }`}
            >
              {settings.applyThemeToDocument ? 'ON' : 'OFF'}
            </button>
          </div>
        </section>

        {/* Section 2: Study & Input Preferences */}
        <section aria-labelledby="settings-study-heading" className="space-y-4">
          <h2
            id="settings-study-heading"
            className="font-display text-lg font-semibold text-[var(--text-primary)]"
          >
            02. Study &amp; iPadOS Controls
          </h2>

          <div className="border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
            {/* Spoiler Mask Mode */}
            <div className="p-4 bg-[var(--bg-surface)] flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  Spoiler Mask Mode
                </p>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Blurs answer letters in the Answer Key table until individually tapped or toggled
                  with the Space key.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.spoilerMask}
                onClick={() => onUpdateSettings({ spoilerMask: !settings.spoilerMask })}
                className={`h-10 min-w-[76px] px-3 border text-xs font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                  settings.spoilerMask
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                    : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                }`}
              >
                {settings.spoilerMask ? 'ON' : 'OFF'}
              </button>
            </div>

            {/* Auto-Follow Section */}
            <div className="p-4 bg-[var(--bg-surface)] flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  Automatic Section Switching
                </p>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Automatically switch the right-hand Answer Key table to match the PDF section
                  currently in view.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoFollowSection}
                onClick={() =>
                  onUpdateSettings({ autoFollowSection: !settings.autoFollowSection })
                }
                className={`h-10 min-w-[76px] px-3 border text-xs font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                  settings.autoFollowSection
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                    : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                }`}
              >
                {settings.autoFollowSection ? 'ON' : 'OFF'}
              </button>
            </div>

            {/* Apple Pencil Instant Ink */}
            <div className="p-4 bg-[var(--bg-surface)] flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  Apple Pencil Instant Ink
                </p>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Write directly with Apple Pencil while fingers remain free for smooth vertical
                  scrolling and pinch-to-zoom.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.pencilInstantInk}
                onClick={() =>
                  onUpdateSettings({ pencilInstantInk: !settings.pencilInstantInk })
                }
                className={`h-10 min-w-[76px] px-3 border text-xs font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                  settings.pencilInstantInk
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                    : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                }`}
              >
                {settings.pencilInstantInk ? 'ON' : 'OFF'}
              </button>
            </div>

            {/* Remove Watermarks on Import */}
            <div className="p-4 bg-[var(--bg-surface)] flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  Remove Watermarks on Import
                </p>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Automatically strips watermark layers, diagonal text stamps, overlay annotations,
                  and faint background watermarks when importing PDFs.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.removeWatermarksOnImport}
                onClick={() =>
                  onUpdateSettings({
                    removeWatermarksOnImport: !settings.removeWatermarksOnImport,
                  })
                }
                className={`h-10 min-w-[76px] px-3 border text-xs font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                  settings.removeWatermarksOnImport
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                    : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                }`}
              >
                {settings.removeWatermarksOnImport ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
        </section>

        {/* Section 3: Keyboard Shortcut Cheat Sheet */}
        <section aria-labelledby="settings-shortcuts-heading" className="space-y-4">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[var(--text-secondary)]" />
            <h2
              id="settings-shortcuts-heading"
              className="font-display text-lg font-semibold text-[var(--text-primary)]"
            >
              03. Hardware Keyboard Shortcuts
            </h2>
          </div>

          <div className="border border-[var(--border-subtle)] overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead className="bg-[var(--bg-surface)] border-b border-[var(--border-subtle)]">
                <tr>
                  <th className="py-2.5 px-4 text-xs font-mono-tabular font-semibold text-[var(--text-secondary)] border-r border-[var(--border-subtle)] w-44">
                    Shortcut
                  </th>
                  <th className="py-2.5 px-4 text-xs font-mono-tabular font-semibold text-[var(--text-secondary)]">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {SHORTCUTS.map((sc) => (
                  <tr key={sc.keys} className="bg-[var(--bg-canvas)]">
                    <td className="py-2.5 px-4 text-xs font-mono-tabular font-semibold text-[var(--text-primary)] border-r border-[var(--border-subtle)]">
                      {sc.keys}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-[var(--text-secondary)]">
                      {sc.description}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Section 4: IndexedDB Storage Monitor & JSON Backup/Restore */}
        <section aria-labelledby="settings-storage-heading" className="space-y-4">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-[var(--text-secondary)]" />
            <h2
              id="settings-storage-heading"
              className="font-display text-lg font-semibold text-[var(--text-primary)]"
            >
              04. IndexedDB Storage &amp; Backup
            </h2>
          </div>

          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 font-mono-tabular">
              <div>
                <p className="text-[11px] text-[var(--text-muted)]">Stored PDFs</p>
                <p className="text-xl font-bold text-[var(--text-primary)] mt-0.5">
                  {stats ? stats.documentCount : '—'}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-[var(--text-muted)]">PDF Footprint</p>
                <p className="text-xl font-bold text-[var(--text-primary)] mt-0.5">
                  {stats ? formatBytes(stats.totalPdfBytes) : '—'}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-[var(--text-muted)]">Annotated Pages</p>
                <p className="text-xl font-bold text-[var(--text-primary)] mt-0.5">
                  {stats ? stats.annotatedPagesCount : '—'}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-[var(--text-muted)]">Ink Strokes</p>
                <p className="text-xl font-bold text-[var(--text-primary)] mt-0.5">
                  {stats ? stats.totalStrokesCount : '—'}
                </p>
              </div>
            </div>

            {stats?.quotaBytes && (
              <div>
                <div className="flex items-center justify-between text-xs font-mono-tabular text-[var(--text-secondary)] mb-1.5">
                  <span>Browser IndexedDB Usage</span>
                  <span>
                    {formatBytes(usedBytes)} / {formatBytes(stats.quotaBytes)}
                  </span>
                </div>
                <div className="w-full h-2 bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                  <div
                    className="h-full bg-[var(--accent)]"
                    style={{ width: `${quotaPct}%` }}
                  />
                </div>
              </div>
            )}

            {/* Backup & Restore Actions */}
            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={handleExportBackup}
                className="h-11 px-4 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-xs font-medium flex items-center gap-2 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Export JSON Backup</span>
              </button>

              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="h-11 px-4 border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] text-xs font-medium flex items-center gap-2 whitespace-nowrap cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span>Restore JSON Backup</span>
              </button>

              <div className="sm:ml-auto">
                {confirmClearAll ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmClearAll(false)}
                      className="h-11 px-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleClearAll}
                      className="h-11 px-4 bg-[var(--danger)] text-[var(--danger-fg)] text-xs font-semibold cursor-pointer"
                    >
                      Confirm Clear All
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(true)}
                    className="h-11 px-4 border border-[var(--danger)] bg-[var(--bg-canvas)] hover:bg-[var(--danger-soft)] text-[var(--danger)] text-xs font-medium flex items-center gap-2 whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Clear Local Storage</span>
                  </button>
                )}
              </div>
            </div>

            {statusMessage && (
              <p
                className={`text-xs font-medium pt-1 ${
                  statusTone === 'error' ? 'text-[var(--danger)]' : 'text-[var(--accent)]'
                }`}
              >
                {statusMessage}
              </p>
            )}
          </div>
        </section>
      </div>
    </main>
  );
};
