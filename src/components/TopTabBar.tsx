import React from 'react';
import { Settings, X } from 'lucide-react';
import { DocumentRecord } from '../types';

export type ActiveTab =
  | { kind: 'library' }
  | { kind: 'settings' }
  | { kind: 'document'; hash: string };

interface TopTabBarProps {
  activeTab: ActiveTab;
  openTabs: DocumentRecord[];
  onSelectLibrary: () => void;
  onSelectDocument: (hash: string) => void;
  onCloseDocument: (hash: string) => void;
  onToggleSettings: () => void;
}

export const TopTabBar: React.FC<TopTabBarProps> = ({
  activeTab,
  openTabs,
  onSelectLibrary,
  onSelectDocument,
  onCloseDocument,
  onToggleSettings,
}) => {
  const isLibrary = activeTab.kind === 'library';
  const isSettings = activeTab.kind === 'settings';

  return (
    <header
      className="safe-area-top-bar w-full shrink-0 border-b border-[var(--border-subtle)] bg-[var(--tab-inactive-bg)] select-none z-40"
    >
      <div
        className="h-11 w-full flex items-stretch"
        role="tablist"
        aria-label="Open documents and navigation"
      >
      {/* Far Left: Pinned Library (⌂) Tab */}
      <button
        type="button"
        role="tab"
        aria-selected={isLibrary}
        onClick={onSelectLibrary}
        className={`h-full min-w-[44px] px-4 flex items-center gap-2 border-r border-[var(--border-subtle)] text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer relative ${
          isLibrary
            ? 'bg-[var(--tab-active-bg)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
        }`}
        title="Document Library (L)"
      >
        <span className="text-base leading-none" aria-hidden="true">
          ⌂
        </span>
        <span className="font-display font-semibold tracking-tight">Library</span>
        {isLibrary && (
          <span
            className="absolute bottom-0 left-0 right-0 h-[2px] bg-[var(--accent)]"
            aria-hidden="true"
          />
        )}
      </button>

      {/* Center: Open PDF Document Tabs */}
      <div className="flex-1 flex items-stretch overflow-x-auto no-scrollbar min-w-0">
        {openTabs.map((doc) => {
          const isActive = activeTab.kind === 'document' && activeTab.hash === doc.hash;
          return (
            <div
              key={doc.hash}
              role="tab"
              aria-selected={isActive}
              className={`h-full flex items-stretch border-r border-[var(--border-subtle)] min-w-[140px] max-w-[230px] shrink-0 relative transition-colors ${
                isActive
                  ? 'bg-[var(--tab-active-bg)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectDocument(doc.hash)}
                className="flex-1 min-w-0 px-3 flex items-center text-left text-xs font-medium cursor-pointer"
                title={doc.title}
              >
                <span className="truncate">{doc.title}</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseDocument(doc.hash);
                }}
                aria-label={`Close ${doc.title}`}
                title="Close tab and free memory"
                className="w-9 h-full shrink-0 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" strokeWidth={2} />
              </button>
              {isActive && (
                <span
                  className="absolute bottom-0 left-0 right-0 h-[2px] bg-[var(--accent)]"
                  aria-hidden="true"
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Far Right: Pinned Settings (⚙) Button */}
      <button
        type="button"
        role="tab"
        aria-selected={isSettings}
        onClick={onToggleSettings}
        aria-label="Settings and Storage Manager"
        title="Settings"
        className={`h-full min-w-[44px] px-3.5 flex items-center justify-center gap-2 border-l border-[var(--border-subtle)] text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer relative ${
          isSettings
            ? 'bg-[var(--tab-active-bg)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
        }`}
      >
        <Settings className="w-4 h-4" strokeWidth={1.8} />
        <span className="hidden sm:inline text-xs font-medium">Settings</span>
        {isSettings && (
          <span
            className="absolute bottom-0 left-0 right-0 h-[2px] bg-[var(--accent)]"
            aria-hidden="true"
          />
        )}
      </button>
      </div>
    </header>
  );
};
