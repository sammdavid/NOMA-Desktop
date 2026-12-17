import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Minus, Square, X } from 'lucide-react';
import { isTauriRuntime } from '../api/tauri';
import type { Track } from '../types';

interface TitlebarProps {
  currentTrack: Track | null;
  isPlaying: boolean;
}

export function Titlebar({ currentTrack, isPlaying }: TitlebarProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    win.isMaximized().then(setIsMaximized).catch(() => {});

    let unlisten: (() => void) | null = null;
    win
      .onResized(() => {
        win.isMaximized().then(setIsMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleMinimize = () => {
    if (!isTauriRuntime()) return;
    getCurrentWindow().minimize().catch(() => {});
  };

  const handleToggleMaximize = () => {
    if (!isTauriRuntime()) return;
    getCurrentWindow().toggleMaximize().catch(() => {});
  };

  const handleClose = () => {
    if (!isTauriRuntime()) return;
    getCurrentWindow().close().catch(() => {});
  };

  return (
    <header
      data-tauri-drag-region
      onDoubleClick={handleToggleMaximize}
      className="h-9 shrink-0 flex items-center justify-between bg-[var(--bg)] border-b border-[var(--outline-variant)]/25 select-none z-40"
    >
      {/* Left: Brand Wordmark */}
      <div
        data-tauri-drag-region
        className="flex items-center gap-2.5 pl-4 pr-3 h-full"
      >
        <span
          data-tauri-drag-region
          className="noma-wordmark text-[11px] text-[var(--on-surface)]/80"
        >
          NOMA
        </span>
      </div>

      {/* Center: Subtle Playing Track Indicator */}
      <div
        data-tauri-drag-region
        className="flex-1 h-full flex items-center justify-center min-w-0 px-4"
      >
        {currentTrack && (
          <div
            data-tauri-drag-region
            className="hidden sm:flex items-center gap-2 text-[11.5px] text-[var(--on-surface-variant)] truncate max-w-[420px]"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isPlaying ? 'bg-[var(--on-surface)]' : 'bg-[var(--outline)]'
              }`}
            />
            <span data-tauri-drag-region className="truncate font-medium">
              {currentTrack.title}
            </span>
            <span data-tauri-drag-region className="opacity-60">
              —
            </span>
            <span data-tauri-drag-region className="truncate opacity-80">
              {currentTrack.artist}
            </span>
          </div>
        )}
      </div>

      {/* Right: Crisp Monochrome Window Controls */}
      <div className="flex items-center h-full shrink-0">
        <button
          type="button"
          onClick={handleMinimize}
          className="w-11 h-full flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-colors"
          title="Minimize"
          aria-label="Minimize"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={handleToggleMaximize}
          className="w-11 h-full flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-colors"
          title={isMaximized ? 'Restore' : 'Maximize'}
          aria-label={isMaximized ? 'Restore' : 'Maximize'}
        >
          {isMaximized ? (
            <Copy className="w-3 h-3" />
          ) : (
            <Square className="w-3 h-3" />
          )}
        </button>

        <button
          type="button"
          onClick={handleClose}
          className="w-11 h-full flex items-center justify-center text-[var(--on-surface-variant)] hover:text-white hover:bg-[#E53935] transition-colors"
          title="Close"
          aria-label="Close"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
