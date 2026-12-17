import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Heart,
  ListMusic,
  Loader2,
  Mic2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Speaker,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  formatAudioSpec,
  formatDuration,
  type LyricsPayload,
  type PlayerStateSnapshot,
} from '../types';
import { nomaApi, resolveArtworkUrl } from '../api/tauri';
import { EqualizerBars, TrackArtwork } from '../components/TrackArtwork';
import { WaveformScrubber } from '../components/WaveformScrubber';

interface NowPlayingViewProps {
  player: PlayerStateSnapshot;
  isFavorite: boolean;
  initialDrawer?: 'none' | 'queue' | 'lyrics';
  onClose: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeek: (positionMs: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleFavorite: () => void;
  onVolumeChange: (volume: number) => void;
  onJumpToQueueIndex: (index: number) => void;
}

export function NowPlayingView({
  player,
  isFavorite,
  initialDrawer = 'none',
  onClose,
  onTogglePlay,
  onNext,
  onPrev,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
  onToggleFavorite,
  onVolumeChange,
  onJumpToQueueIndex,
}: NowPlayingViewProps) {
  const [activeDrawer, setActiveDrawer] = useState<'none' | 'queue' | 'lyrics'>(initialDrawer);
  const [scrubFraction, setScrubFraction] = useState<number | null>(null);
  const [lyricsCache, setLyricsCache] = useState<Record<string, LyricsPayload>>({});
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [lyricsError, setLyricsError] = useState<string | null>(null);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);

  const track = player.currentTrack;
  const currentLyrics = track ? lyricsCache[track.id] : undefined;

  const loadLyricsForTrack = (trackId: string, force = false) => {
    if (!force && lyricsCache[trackId]) return;
    setLyricsLoading(true);
    setLyricsError(null);
    nomaApi
      .getTrackLyrics(trackId)
      .then((payload) => {
        setLyricsCache((prev) => ({ ...prev, [trackId]: payload }));
      })
      .catch((err) => {
        setLyricsError(String(err));
      })
      .finally(() => {
        setLyricsLoading(false);
      });
  };

  useEffect(() => {
    if (activeDrawer === 'lyrics' && track) {
      loadLyricsForTrack(track.id);
    }
  }, [activeDrawer, track?.id]);

  const activeLyricIndex = useMemo(() => {
    if (!currentLyrics?.synced || currentLyrics.lines.length === 0) return -1;
    const pos = player.positionMs + 180; // tiny look-ahead feels snappy
    let idx = -1;
    for (let i = 0; i < currentLyrics.lines.length; i++) {
      if (currentLyrics.lines[i].timeMs <= pos) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [currentLyrics, player.positionMs]);

  useEffect(() => {
    if (activeDrawer === 'lyrics' && activeLyricIndex >= 0 && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [activeDrawer, activeLyricIndex]);
  const durationMs = player.durationMs || track?.durationMs || 0;
  const progress = durationMs > 0 ? Math.min(1, player.positionMs / durationMs) : 0;
  const displayPosMs =
    scrubFraction !== null ? Math.round(scrubFraction * durationMs) : player.positionMs;
  const backdropUrl = resolveArtworkUrl(track?.artPath);

  return (
    <div className="fixed inset-x-0 bottom-0 top-9 z-50 bg-[#000000] text-[#F5F5F5] flex flex-col overflow-hidden">
      {/* Subtle Ambient Blurred Artwork Backdrop (matching Noma Android NowPlayingScreen) */}
      {backdropUrl && (
        <div
          className="absolute inset-0 bg-cover bg-center scale-125 blur-[90px] opacity-25 pointer-events-none"
          style={{ backgroundImage: `url("${backdropUrl}")` }}
        />
      )}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(circle at 50% 35%, rgba(0,0,0,0.35) 0%, rgba(0,0,0,0.88) 78%, #000000 100%)',
        }}
      />

      {/* Top Bar */}
      <header className="relative z-10 flex items-center justify-between px-8 py-6">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-white/10 hover:bg-white/15 text-[13px] font-semibold transition-colors"
        >
          <ChevronDown className="w-4 h-4" />
          <span>Minimize</span>
        </button>

        <div className="noma-wordmark text-[13px] text-white/75">NOMA</div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveDrawer((d) => (d === 'lyrics' ? 'none' : 'lyrics'))}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-[13px] font-semibold transition-colors ${
              activeDrawer === 'lyrics'
                ? 'bg-white text-black'
                : 'bg-white/10 hover:bg-white/15 text-white'
            }`}
          >
            <Mic2 className="w-4 h-4" />
            <span>Lyrics</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveDrawer((d) => (d === 'queue' ? 'none' : 'queue'))}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-[13px] font-semibold transition-colors ${
              activeDrawer === 'queue'
                ? 'bg-white text-black'
                : 'bg-white/10 hover:bg-white/15 text-white'
            }`}
          >
            <ListMusic className="w-4 h-4" />
            <span>Up Next ({player.queue.length})</span>
          </button>
        </div>
      </header>

      {/* Center Content */}
      <div className="relative z-10 flex-1 min-h-0 flex items-center justify-center px-10 pb-10 gap-12">
        {/* Main Artwork + Controls Column */}
        <div className="w-full max-w-[540px] flex flex-col items-center gap-7">
          <div className="w-[320px] h-[320px] sm:w-[360px] sm:h-[360px] rounded-2xl overflow-hidden shadow-[0_28px_72px_rgba(0,0,0,0.75)]">
            <TrackArtwork
              artPath={track?.artPath}
              alt={track?.album ?? 'Album art'}
              rounded="lg"
              className="w-full h-full"
            />
          </div>

          {/* Track Title + Favorite */}
          <div className="w-full flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-[24px] font-bold tracking-[-0.02em] text-[#F5F5F5] truncate">
                {track?.title ?? 'Nothing playing'}
              </h2>
              <p className="text-[14.5px] text-[#A8AAB0] truncate mt-0.5">
                {track ? `${track.artist} · ${track.album}` : ''}
              </p>
              {track && (
                <p className="text-[11.5px] font-medium text-[#7C7F86] mt-1.5">
                  {formatAudioSpec(track)}
                </p>
              )}
            </div>

            {track && (
              <button
                type="button"
                onClick={onToggleFavorite}
                className="p-2.5 rounded-full bg-white/10 hover:bg-white/15 transition-colors shrink-0"
                aria-label={isFavorite ? 'Remove favorite' : 'Favorite track'}
              >
                <Heart
                  className={`w-5 h-5 ${isFavorite ? 'fill-white text-white' : 'text-white/75'}`}
                />
              </button>
            )}
          </div>

          {/* 52-bar Waveform Scrubber */}
          <div className="w-full space-y-2">
            <WaveformScrubber
              seedKey={track?.id ?? 'now-playing'}
              bars={player.waveform}
              progress={progress}
              isPlaying={player.isPlaying}
              liveLevel={player.liveLevel}
              height={42}
              barCount={52}
              activeColor="#F5F5F5"
              inactiveColor="rgba(255,255,255,0.22)"
              onScrubPreview={setScrubFraction}
              onSeek={(f) => {
                if (durationMs > 0) onSeek(f * durationMs);
              }}
            />
            <div className="flex justify-between text-[12px] text-[#A8AAB0] tabular-nums">
              <span>{formatDuration(displayPosMs)}</span>
              <span>{formatDuration(durationMs)}</span>
            </div>
          </div>

          {/* Transport Controls */}
          <div className="w-full flex items-center justify-between">
            <button
              type="button"
              onClick={onToggleShuffle}
              className={`p-3 rounded-full transition-colors ${
                player.shuffle ? 'bg-white/15 text-white' : 'text-white/60 hover:text-white'
              }`}
              aria-label="Shuffle"
            >
              <Shuffle className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-5">
              <button
                type="button"
                onClick={onPrev}
                className="p-3 rounded-full text-white/80 hover:text-white transition-colors"
                aria-label="Previous"
              >
                <SkipBack className="w-6 h-6 fill-current" />
              </button>

              <button
                type="button"
                onClick={onTogglePlay}
                className="w-16 h-16 rounded-full bg-[#F5F5F5] text-[#000000] flex items-center justify-center hover:scale-[1.03] active:scale-95 transition-transform"
                aria-label={player.isPlaying ? 'Pause' : 'Play'}
              >
                {player.isPlaying ? (
                  <Pause className="w-7 h-7 fill-current" />
                ) : (
                  <Play className="w-7 h-7 fill-current ml-0.5" />
                )}
              </button>

              <button
                type="button"
                onClick={onNext}
                className="p-3 rounded-full text-white/80 hover:text-white transition-colors"
                aria-label="Next"
              >
                <SkipForward className="w-6 h-6 fill-current" />
              </button>
            </div>

            <button
              type="button"
              onClick={onCycleRepeat}
              className={`p-3 rounded-full transition-colors ${
                player.repeatMode !== 'off'
                  ? 'bg-white/15 text-white'
                  : 'text-white/60 hover:text-white'
              }`}
              aria-label="Repeat"
            >
              {player.repeatMode === 'one' ? (
                <Repeat1 className="w-5 h-5" />
              ) : (
                <Repeat className="w-5 h-5" />
              )}
            </button>
          </div>

          {/* Footer Output + Volume */}
          <div className="w-full flex items-center justify-between pt-1 text-[12px] text-[#A8AAB0]">
            <span className="inline-flex items-center gap-2 truncate max-w-[260px]">
              <Speaker className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{player.outputDevice}</span>
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onVolumeChange(player.volume > 0 ? 0 : 0.85)}
                className="text-white/70 hover:text-white"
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
                className="w-24 accent-white cursor-pointer h-1"
              />
            </div>
          </div>
        </div>

        {/* Collapsible Side Queue Drawer */}
        {activeDrawer === 'queue' && (
          <div className="hidden lg:flex flex-col w-[360px] h-[560px] rounded-2xl bg-[#111216] border border-white/10 overflow-hidden">
            <div className="px-5 py-4 border-b border-white/10 font-semibold text-[14px]">
              Up Next
            </div>
            <div className="flex-1 overflow-y-auto px-2 py-2">
              {player.queue.map((qTrack, idx) => {
                const active = player.queueIndex === idx;
                return (
                  <button
                    key={`${qTrack.id}-${idx}`}
                    type="button"
                    onClick={() => onJumpToQueueIndex(idx)}
                    className={`w-full px-3 py-2 rounded-xl flex items-center gap-3 text-left transition-colors ${
                      active ? 'bg-white/12' : 'hover:bg-white/6'
                    }`}
                  >
                    <TrackArtwork
                      artPath={qTrack.artPath}
                      alt={qTrack.album}
                      size={38}
                      rounded="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold text-white truncate">
                        {qTrack.title}
                      </div>
                      <div className="text-[11.5px] text-[#A8AAB0] truncate">
                        {qTrack.artist}
                      </div>
                    </div>
                    {active && <EqualizerBars playing={player.isPlaying} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Collapsible Synced Lyrics Drawer (Embedded + LRCLIB) */}
        {activeDrawer === 'lyrics' && (
          <div className="hidden lg:flex flex-col w-[400px] h-[560px] rounded-2xl bg-[#111216] border border-white/10 overflow-hidden">
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[14px]">Lyrics</span>
                {currentLyrics && currentLyrics.source !== 'none' && (
                  <span className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-white/10 text-white/75 uppercase tracking-wider">
                    {currentLyrics.source === 'embedded' ? 'Embedded' : 'LRCLIB'}
                    {currentLyrics.synced ? ' · Synced' : ''}
                  </span>
                )}
              </div>
              {track && (
                <button
                  type="button"
                  onClick={() => loadLyricsForTrack(track.id, true)}
                  disabled={lyricsLoading}
                  className="p-1.5 rounded-full hover:bg-white/10 text-white/70 hover:text-white transition-colors"
                  title="Refresh lyrics"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${lyricsLoading ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-6">
              {!track ? (
                <p className="text-[13.5px] text-white/50 text-center pt-20">
                  Play a track to view lyrics.
                </p>
              ) : lyricsLoading && !currentLyrics ? (
                <div className="flex flex-col items-center justify-center h-full gap-3 text-white/60">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="text-[13px]">Fetching lyrics…</span>
                </div>
              ) : lyricsError ? (
                <div className="text-center pt-16 space-y-3">
                  <p className="text-[13px] text-red-400">{lyricsError}</p>
                  <button
                    type="button"
                    onClick={() => loadLyricsForTrack(track.id, true)}
                    className="px-4 py-2 rounded-full bg-white/10 hover:bg-white/15 text-[12.5px] font-semibold"
                  >
                    Try Again
                  </button>
                </div>
              ) : currentLyrics?.instrumental ? (
                <div className="text-center pt-24 space-y-1.5">
                  <p className="text-[16px] font-bold text-white/90">Instrumental</p>
                  <p className="text-[13px] text-white/50">No vocals detected for this track.</p>
                </div>
              ) : currentLyrics?.synced && currentLyrics.lines.length > 0 ? (
                <div className="space-y-4 py-8">
                  {currentLyrics.lines.map((line, idx) => {
                    const isActive = idx === activeLyricIndex;
                    const isPast = activeLyricIndex >= 0 && idx < activeLyricIndex;
                    return (
                      <button
                        key={`${line.timeMs}-${idx}`}
                        ref={isActive ? activeLineRef : null}
                        type="button"
                        onClick={() => onSeek(line.timeMs)}
                        className={`block w-full text-left transition-all duration-200 leading-snug ${
                          isActive
                            ? 'text-[19px] font-bold text-white scale-[1.01] origin-left'
                            : isPast
                              ? 'text-[15.5px] font-medium text-white/35 hover:text-white/75'
                              : 'text-[15.5px] font-medium text-white/55 hover:text-white/85'
                        }`}
                      >
                        {line.text || '♪'}
                      </button>
                    );
                  })}
                </div>
              ) : currentLyrics?.plain ? (
                <div className="whitespace-pre-wrap text-[14.5px] leading-relaxed text-white/80 font-medium">
                  {currentLyrics.plain}
                </div>
              ) : (
                <div className="text-center pt-20 space-y-2">
                  <p className="text-[14px] font-semibold text-white/80">No lyrics found</p>
                  <p className="text-[12.5px] text-white/45">
                    Checked embedded tags and LRCLIB for &ldquo;{track.title}&rdquo;.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
