import { useState } from 'react';
import { Check, Folder, FolderPlus, RefreshCw, Speaker, Trash2 } from 'lucide-react';
import type { LibrarySnapshot, PlayerStateSnapshot, ThemeMode } from '../types';

interface SettingsViewProps {
  theme: ThemeMode;
  userName: string;
  minimizeToTray: boolean;
  library: LibrarySnapshot;
  player: PlayerStateSnapshot;
  onSelectTheme: (mode: ThemeMode) => void;
  onSaveUserName: (name: string) => void;
  onToggleMinimizeToTray: (enabled: boolean) => void;
  onAddDirectory: () => void;
  onRemoveDirectory: (path: string) => void;
  onRescan: () => void;
  onSelectOutput: (deviceName: string | null) => void;
}

const THEME_OPTIONS: {
  id: ThemeMode;
  title: string;
  subtitle: string;
  swatch: string;
  border: string;
}[] = [
  {
    id: 'light',
    title: 'Light',
    subtitle: 'Editorial paper white (#FBF9F9)',
    swatch: '#FBF9F9',
    border: '#C4C7C7',
  },
  {
    id: 'dark',
    title: 'Dark',
    subtitle: 'Soft studio slate (#121316)',
    swatch: '#121316',
    border: '#34373E',
  },
  {
    id: 'amoled',
    title: 'AMOLED Black',
    subtitle: 'Pure pitch black (#000000)',
    swatch: '#000000',
    border: '#26262B',
  },
];

export function SettingsView({
  theme,
  userName,
  minimizeToTray,
  library,
  player,
  onSelectTheme,
  onSaveUserName,
  onToggleMinimizeToTray,
  onAddDirectory,
  onRemoveDirectory,
  onRescan,
  onSelectOutput,
}: SettingsViewProps) {
  const [nameDraft, setNameDraft] = useState(userName);

  return (
    <div className="px-8 pt-8 pb-32 max-w-[840px] mx-auto space-y-9">
      <div>
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--on-surface-variant)]">
          Preferences
        </p>
        <h1 className="text-[30px] font-bold tracking-[-0.025em] text-[var(--on-surface)] mt-1">
          Settings
        </h1>
      </div>

      {/* Appearance — Exact 3 Noma Themes */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-bold text-[var(--on-surface)]">Appearance</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {THEME_OPTIONS.map((opt) => {
            const selected = theme === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onSelectTheme(opt.id)}
                className={`noma-card p-4 flex items-center gap-3.5 text-left transition-all ${
                  selected ? 'ring-1 ring-[var(--on-surface)]' : ''
                }`}
              >
                <span
                  className="w-8 h-8 rounded-full shrink-0 border"
                  style={{ backgroundColor: opt.swatch, borderColor: opt.border }}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-semibold text-[var(--on-surface)]">
                    {opt.title}
                  </div>
                  <div className="text-[11.5px] text-[var(--on-surface-variant)] truncate">
                    {opt.subtitle}
                  </div>
                </div>
                <span
                  className={`w-5 h-5 rounded-full flex items-center justify-center border shrink-0 ${
                    selected
                      ? 'bg-[var(--on-surface)] border-[var(--on-surface)] text-[var(--on-primary)]'
                      : 'border-[var(--outline-variant)]'
                  }`}
                >
                  {selected && <Check className="w-3 h-3" strokeWidth={2.5} />}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Music Directories */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-[15px] font-bold text-[var(--on-surface)]">Music Directories</h2>
            <p className="text-[12.5px] text-[var(--on-surface-variant)] mt-0.5">
              Scanned recursively for FLAC, WAV, ALAC, MP3, AAC, OGG, and OPUS tracks.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRescan}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[12.5px] font-semibold text-[var(--on-surface)] transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${library.isScanning ? 'animate-spin' : ''}`} />
              <span>Rescan</span>
            </button>
            <button
              type="button"
              onClick={onAddDirectory}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[12.5px] font-semibold hover:opacity-90 transition-opacity"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Add Folder</span>
            </button>
          </div>
        </div>

        <div className="noma-card p-3 space-y-2">
          {library.musicDirs.length === 0 ? (
            <div className="py-6 text-center text-[13px] text-[var(--on-surface-variant)]">
              No folders selected yet.
            </div>
          ) : (
            library.musicDirs.map((dir) => (
              <div
                key={dir}
                className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[var(--surface-container)]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Folder className="w-4 h-4 text-[var(--on-surface-variant)] shrink-0" />
                  <span className="text-[13px] text-[var(--on-surface)] truncate">{dir}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onRemoveDirectory(dir)}
                  className="p-1.5 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--destructive)] transition-colors shrink-0"
                  aria-label={`Remove ${dir}`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Audio Output Device */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-bold text-[var(--on-surface)]">Audio Output (WASAPI)</h2>
        <div className="noma-card p-3 space-y-1.5">
          {player.availableOutputs.map((dev) => {
            const active = dev === player.outputDevice;
            return (
              <button
                key={dev}
                type="button"
                onClick={() => onSelectOutput(dev === 'System Default' ? null : dev)}
                className={`w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-3 text-left transition-colors ${
                  active ? 'bg-[var(--surface-container)]' : 'hover:bg-[var(--surface-container)]/50'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Speaker className="w-4 h-4 text-[var(--on-surface-variant)] shrink-0" />
                  <span className="text-[13px] font-medium text-[var(--on-surface)] truncate">
                    {dev}
                  </span>
                </span>
                {active && <Check className="w-4 h-4 text-[var(--on-surface)] shrink-0" />}
              </button>
            );
          })}
        </div>
      </section>

      {/* Profile Display Name */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-bold text-[var(--on-surface)]">Profile</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSaveUserName(nameDraft);
          }}
          className="noma-card p-4 flex items-center gap-3"
        >
          <input
            type="text"
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            placeholder="Your display name (shown on Home greeting)"
            className="flex-1 bg-[var(--surface-container)] rounded-full px-4 py-2 text-[13.5px] text-[var(--on-surface)] placeholder:text-[var(--on-surface-variant)] focus:outline-none"
          />
          <button
            type="submit"
            className="px-4 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold"
          >
            Save
          </button>
        </form>
      </section>

      {/* Desktop & System Tray */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-bold text-[var(--on-surface)]">Desktop &amp; System Tray</h2>
        <div className="noma-card p-4 flex items-center justify-between gap-4">
          <div>
            <div className="text-[13.5px] font-semibold text-[var(--on-surface)]">
              Keep running in system tray on close
            </div>
            <p className="text-[12px] text-[var(--on-surface-variant)] mt-0.5">
              Clicking the close button minimizes NOMA to the Windows notification tray so music and
              media keys keep playing. Use &ldquo;Quit NOMA&rdquo; from the tray menu to exit completely.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={minimizeToTray}
            onClick={() => onToggleMinimizeToTray(!minimizeToTray)}
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
              minimizeToTray ? 'bg-[var(--on-surface)]' : 'bg-[var(--surface-high)]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform ${
                minimizeToTray
                  ? 'translate-x-5 bg-[var(--on-primary)]'
                  : 'translate-x-0 bg-[var(--on-surface-variant)]'
              }`}
            />
          </button>
        </div>
      </section>
    </div>
  );
}
