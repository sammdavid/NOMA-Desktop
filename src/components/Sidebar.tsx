import {
  ArrowLeftRight,
  Home,
  Library,
  ListMusic,
  Settings,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import type { MainTab } from '../types';

interface SidebarProps {
  activeTab: MainTab;
  onSelectTab: (tab: MainTab) => void;
  trackCount: number;
  queueCount: number;
  phoneConnected?: boolean;
  isScanning?: boolean;
}

const PRIMARY_ITEMS: { id: MainTab; label: string; icon: typeof Home }[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'library', label: 'Library', icon: Library },
  { id: 'queue', label: 'Queue', icon: ListMusic },
];

const COMPANION_ITEMS: { id: MainTab; label: string; icon: typeof Smartphone }[] = [
  { id: 'phone', label: 'Phone Connect', icon: Smartphone },
  { id: 'transfer', label: 'Transfer', icon: ArrowLeftRight },
  { id: 'metadata', label: 'Metadata Utility', icon: Sparkles },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  trackCount,
  queueCount,
  phoneConnected = false,
  isScanning = false,
}: SidebarProps) {
  return (
    <aside className="noma-sidebar w-[228px] shrink-0 flex flex-col justify-between h-full px-3.5 py-6">
      <div className="flex flex-col gap-7">
        {/* Editorial NOMA Wordmark */}
        <div className="px-3 pt-1 flex items-center justify-between">
          <span className="noma-wordmark text-[18px] text-[var(--on-surface)]">
            NOMA
          </span>
          {isScanning && (
            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-[var(--surface-container)] text-[var(--on-surface-variant)]">
              Scanning
            </span>
          )}
        </div>

        {/* Core Navigation */}
        <nav className="flex flex-col gap-1" aria-label="Primary navigation">
          {PRIMARY_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            const badge =
              id === 'queue' && queueCount > 0
                ? String(queueCount)
                : id === 'library' && trackCount > 0
                  ? String(trackCount)
                  : null;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectTab(id)}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-full text-[13.5px] transition-colors ${
                  active
                    ? 'bg-[var(--dock-active)] text-[var(--on-surface)] font-semibold'
                    : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)]/60 font-medium'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-[17px] h-[17px]" strokeWidth={active ? 2.1 : 1.75} />
                  <span>{label}</span>
                </span>
                {badge && (
                  <span className="text-[11px] font-medium text-[var(--on-surface-variant)] tabular-nums">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Companion & Utilities */}
        <div className="flex flex-col gap-1">
          <div className="px-3.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--on-surface-variant)]/75">
            Companion & Tools
          </div>
          {COMPANION_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectTab(id)}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-full text-[13.5px] transition-colors ${
                  active
                    ? 'bg-[var(--dock-active)] text-[var(--on-surface)] font-semibold'
                    : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)]/60 font-medium'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-[17px] h-[17px]" strokeWidth={active ? 2.1 : 1.75} />
                  <span>{label}</span>
                </span>
                {id === 'phone' && (
                  <span
                    className={`w-2 h-2 rounded-full ${
                      phoneConnected ? 'bg-emerald-500' : 'bg-[var(--outline-variant)]'
                    }`}
                    title={phoneConnected ? 'Phone connected' : 'Phone not paired'}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Settings Trigger */}
      <div className="pt-4 border-t border-[var(--divider)]">
        <button
          type="button"
          onClick={() => onSelectTab('settings')}
          className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-full text-[13.5px] transition-colors ${
            activeTab === 'settings'
              ? 'bg-[var(--dock-active)] text-[var(--on-surface)] font-semibold'
              : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)]/60 font-medium'
          }`}
        >
          <Settings
            className="w-[17px] h-[17px]"
            strokeWidth={activeTab === 'settings' ? 2.1 : 1.75}
          />
          <span>Settings</span>
        </button>
      </div>
    </aside>
  );
}
