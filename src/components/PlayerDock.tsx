import { useEffect, useRef, useState } from 'react';
import {
  Check,
  HardDrive,
  ListMusic,
  Maximize2,
  Mic2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Smartphone,
  Speaker,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatDuration, type PlayerStateSnapshot } from '../types';
import { TrackArtwork } from './TrackArtwork';
import { WaveformScrubber } from './WaveformScrubber';

interface PlayerDockProps {
  player: PlayerStateSnapshot;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeek: (positionMs: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onVolumeChange: (volume: number) => void;
  onSelectOutput: (deviceName: string | null) => void;
  onOpenQueue: () => void;
  onOpenLyrics: () => void;
  onOpenNowPlaying: () => void;
}

export function PlayerDock({
  player,
  onTogglePlay,
  onNext,
  onPrev,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
  onVolumeChange,
  onSelectOutput,
  onOpenQueue,
  onOpenLyrics,
  onOpenNowPlaying,
}: PlayerDockProps) {
  const [scrubFraction, setScrubFraction] = useState<number | null>(null);
  const [outputOpen, setOutputOpen] = useState(false);
  const outputRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!outputOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (outputRef.current && !outputRef.current.contains(e.target as Node)) {
        setOutputOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [outputOpen]);

  const track = player.currentTrack;
  const durationMs = player.durationMs || track?.durationMs || 0;
  const progress = durationMs > 0 ? Math.min(1, player.positionMs / durationMs) : 0;
  const displayPosMs =
    scrubFraction !== null ? Math.round(scrubFraction * durationMs) : player.positionMs;

  return (
    <div className="pointer-events-none fixed bottom-4 left-[244px] right-5 z-30 flex justify-center">
      <div className="pointer-events-auto noma-dock w-full max-w-[1140px] px-4 py-2.5 flex items-center gap-4">
        {/* Left: Circular artwork + Track Meta */}
        <button
          type="button"
          onClick={onOpenNowPlaying}
          disabled={!track}
          className="flex items-center gap-3 min-w-0 w-[235px] shrink-0 text-left group disabled:cursor-default"
        >
          <TrackArtwork
            artPath={track?.artPath}
            alt={track?.album ?? 'No track'}
            size={44}
            rounded="full"
            className="transition-transform duration-300 group-hover:scale-105"
          />
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-semibold text-[var(--on-surface)] truncate">
              {track ? track.title : 'Nothing playing'}
            </div>
            <div className="text-[12px] text-[var(--on-surface-variant)] truncate">
              {track ? track.artist : 'Choose a track to begin'}
            </div>
          </div>
        </button>

        {/* Center: Transport + 52-bar Waveform Scrubber */}
        <div className="flex-1 min-w-0 flex items-center gap-4">
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleShuffle}
              className={`p-2 rounded-full transition-colors ${
                player.shuffle
                  ? 'text-[var(--on-surface)] bg-[var(--dock-active)]'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
              title="Shuffle"
              aria-label="Shuffle"
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onPrev}
              className="p-2 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] transition-colors"
              title="Previous"
              aria-label="Previous"
            >
              <SkipBack className="w-4 h-4 fill-current" />
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              className="w-10 h-10 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] flex items-center justify-center hover:opacity-90 active:scale-95 transition-all"
              title={player.isPlaying ? 'Pause' : 'Play'}
              aria-label={player.isPlaying ? 'Pause' : 'Play'}
            >
              {player.isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={onNext}
              className="p-2 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] transition-colors"
              title="Next"
              aria-label="Next"
            >
              <SkipForward className="w-4 h-4 fill-current" />
            </button>

            <button
              type="button"
              onClick={onCycleRepeat}
              className={`p-2 rounded-full transition-colors ${
                player.repeatMode !== 'off'
                  ? 'text-[var(--on-surface)] bg-[var(--dock-active)]'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
              title={`Repeat: ${player.repeatMode}`}
              aria-label={`Repeat: ${player.repeatMode}`}
            >
              {player.repeatMode === 'one' ? (
                <Repeat1 className="w-3.5 h-3.5" />
              ) : (
                <Repeat className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {/* 52-bar Waveform Scrubber */}
          <div className="flex-1 min-w-[140px] flex items-center gap-2.5">
            <span className="text-[11px] font-medium text-[var(--on-surface-variant)] tabular-nums w-9 text-right shrink-0">
              {formatDuration(displayPosMs)}
            </span>
            <WaveformScrubber
              seedKey={track?.id ?? 'idle'}
              bars={player.waveform}
              progress={progress}
              isPlaying={player.isPlaying}
              liveLevel={player.liveLevel}
              height={26}
              barCount={52}
              onScrubPreview={setScrubFraction}
              onSeek={(f) => {
                if (durationMs > 0) {
                  onSeek(f * durationMs);
                }
              }}
            />
            <span className="text-[11px] font-medium text-[var(--on-surface-variant)] tabular-nums w-9 shrink-0">
              {formatDuration(durationMs)}
            </span>
          </div>
        </div>

        {/* Right: Source Badge, Queue, Output + Volume, Expand */}
        <div className="flex items-center gap-1.5 shrink-0">
          {track && (
            <span
              className="hidden xl:inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--surface-container)] text-[var(--on-surface-variant)]"
              title={
                track.source === 'phone'
                  ? player.bufferProgress >= 0.99
                    ? '100% cached in PC RAM (zero mid-track buffering)'
                    : `Buffering into PC RAM (${Math.round(player.bufferProgress * 100)}%)`
                  : 'Playing from local PC storage'
              }
            >
              {track.source === 'phone' ? (
                <Smartphone className="w-3 h-3" />
              ) : (
                <HardDrive className="w-3 h-3" />
              )}
              <span>
                {track.source === 'phone'
                  ? player.bufferProgress >= 0.99
                    ? 'Phone · RAM'
                    : `Phone · ${Math.max(1, Math.round(player.bufferProgress * 100))}%`
                  : 'Local'}
              </span>
            </span>
          )}

          <button
            type="button"
            onClick={onOpenLyrics}
            disabled={!track}
            className="p-2 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--dock-active)] disabled:opacity-40 transition-colors"
            title="Synced Lyrics"
            aria-label="Synced Lyrics"
          >
            <Mic2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onOpenQueue}
            className="p-2 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--dock-active)] transition-colors"
            title="Queue"
            aria-label="Queue"
          >
            <ListMusic className="w-4 h-4" />
          </button>

          {/* Audio Output Picker */}
          <div className="relative" ref={outputRef}>
            <button
              type="button"
              onClick={() => setOutputOpen((o) => !o)}
              className="p-2 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--dock-active)] transition-colors"
              title={`Audio Output: ${player.outputDevice}`}
              aria-label="Audio Output"
            >
              <Speaker className="w-4 h-4" />
            </button>

            {outputOpen && (
              <div className="absolute right-0 bottom-12 w-72 rounded-2xl bg-[var(--surface-lowest)] border border-[var(--outline-variant)]/50 shadow-2xl p-2 z-50">
                <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)]">
                  WASAPI Audio Output
                </div>
                <div className="max-h-60 overflow-y-auto">
                  {player.availableOutputs.map((dev) => {
                    const active =
                      dev === player.outputDevice ||
                      (dev === 'System Default' && player.outputDevice === 'System Default');
                    return (
                      <button
                        key={dev}
                        type="button"
                        onClick={() => {
                          onSelectOutput(dev === 'System Default' ? null : dev);
                          setOutputOpen(false);
                        }}
                        className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-[12.5px] hover:bg-[var(--surface-container)] transition-colors"
                      >
                        <span className="truncate text-[var(--on-surface)]">{dev}</span>
                        {active && <Check className="w-3.5 h-3.5 shrink-0 text-[var(--on-surface)]" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Volume */}
          <div className="hidden md:flex items-center gap-1.5 pl-1 pr-2">
            <button
              type="button"
              onClick={() => onVolumeChange(player.volume > 0 ? 0 : 0.85)}
              className="p-1 text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]"
              aria-label="Mute or unmute"
            >
              {player.volume === 0 ? (
                <VolumeX className="w-4 h-4" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={player.volume}
              onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
              aria-label="Volume"
              className="w-20 accent-[var(--on-surface)] cursor-pointer h-1"
            />
          </div>

          <button
            type="button"
            onClick={onOpenNowPlaying}
            disabled={!track}
            className="p-2 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--dock-active)] transition-colors disabled:opacity-35"
            title="Immersive Now Playing"
            aria-label="Immersive Now Playing"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
