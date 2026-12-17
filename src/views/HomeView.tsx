import { useMemo } from 'react';
import { FolderPlus, Pause, Play, RefreshCw, Shuffle, Smartphone } from 'lucide-react';
import {
  formatAudioSpec,
  formatDuration,
  getGreeting,
  type DetailTarget,
  type LibrarySnapshot,
  type PlayerStateSnapshot,
  type Track,
} from '../types';
import { TrackArtwork } from '../components/TrackArtwork';
import { WaveformScrubber } from '../components/WaveformScrubber';

interface HomeViewProps {
  userName: string;
  library: LibrarySnapshot;
  player: PlayerStateSnapshot;
  onPlayTrack: (trackId: string) => void;
  onPlayQueue: (trackIds: string[], startIndex?: number, shuffle?: boolean) => void;
  onTogglePlay: () => void;
  onSeek: (positionMs: number) => void;
  onOpenNowPlaying: () => void;
  onOpenDetail: (target: DetailTarget) => void;
  onAddMusicFolder: () => void;
  onOpenPhoneConnect: () => void;
  onRescan: () => void;
}

export function HomeView({
  userName,
  library,
  player,
  onPlayTrack,
  onPlayQueue,
  onTogglePlay,
  onSeek,
  onOpenNowPlaying,
  onOpenDetail,
  onAddMusicFolder,
  onOpenPhoneConnect,
  onRescan,
}: HomeViewProps) {
  const trackMap = useMemo(() => {
    const map = new Map<string, Track>();
    library.tracks.forEach((t) => map.set(t.id, t));
    return map;
  }, [library.tracks]);

  const recentlyPlayed = useMemo(() => {
    const resolved = library.recentlyPlayedIds
      .map((id) => trackMap.get(id))
      .filter((t): t is Track => Boolean(t));
    if (resolved.length > 0) return resolved.slice(0, 8);
    return library.tracks.slice(0, 8);
  }, [library.recentlyPlayedIds, library.tracks, trackMap]);

  const featuredTrack = player.currentTrack ?? recentlyPlayed[0] ?? library.tracks[0] ?? null;

  const jumpBackAlbums = useMemo(() => {
    const seen = new Map<string, { album: string; artist: string; artPath?: string | null; count: number }>();
    for (const t of library.tracks) {
      const existing = seen.get(t.album);
      if (existing) {
        existing.count += 1;
        if (!existing.artPath && t.artPath) existing.artPath = t.artPath;
      } else {
        seen.set(t.album, {
          album: t.album,
          artist: t.albumArtist || t.artist,
          artPath: t.artPath,
          count: 1,
        });
      }
    }
    return Array.from(seen.values()).slice(0, 10);
  }, [library.tracks]);

  const featuredIsCurrent = featuredTrack && player.currentTrack?.id === featuredTrack.id;
  const featuredDuration =
    (featuredIsCurrent ? player.durationMs : featuredTrack?.durationMs) || 0;
  const featuredProgress =
    featuredIsCurrent && featuredDuration > 0
      ? Math.min(1, player.positionMs / featuredDuration)
      : 0;

  return (
    <div className="px-8 pt-8 pb-32 max-w-[1280px] mx-auto space-y-10">
      {/* Header Row */}
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--on-surface-variant)]">
            Overview
          </p>
          <h1 className="text-[30px] font-bold tracking-[-0.025em] text-[var(--on-surface)] mt-1">
            {getGreeting(userName)}
          </h1>
        </div>

        <div className="flex items-center gap-2.5">
          {library.tracks.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onPlayQueue(
                  library.tracks.map((t) => t.id),
                  0,
                  true,
                )
              }
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold hover:opacity-90 transition-opacity"
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span>Shuffle All</span>
            </button>
          )}
          <button
            type="button"
            onClick={onRescan}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-[var(--surface-container)] text-[var(--on-surface)] text-[13px] font-medium hover:bg-[var(--surface-high)] transition-colors"
            title="Rescan music directories"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${library.isScanning ? 'animate-spin' : ''}`} />
            <span>{library.isScanning ? 'Scanning...' : 'Rescan'}</span>
          </button>
        </div>
      </div>

      {/* Empty Library Onboarding Card */}
      {library.tracks.length === 0 && !library.isScanning ? (
        <div className="noma-card p-10 flex flex-col items-center justify-center text-center gap-4">
          <div className="w-14 h-14 rounded-full bg-[var(--surface-container)] flex items-center justify-center text-[var(--on-surface)]">
            <FolderPlus className="w-6 h-6" strokeWidth={1.7} />
          </div>
          <div className="max-w-md space-y-1.5">
            <h2 className="text-[20px] font-bold text-[var(--on-surface)]">
              Add your local music library
            </h2>
            <p className="text-[13.5px] text-[var(--on-surface-variant)] leading-relaxed">
              Point Noma Desktop at any folder of FLAC, WAV, ALAC, MP3, AAC, OGG, or OPUS files.
              Your music stays strictly on disk with native lossless playback.
            </p>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onAddMusicFolder}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13.5px] font-semibold hover:opacity-90 transition-opacity"
            >
              <FolderPlus className="w-4 h-4" />
              <span>Choose Music Folder</span>
            </button>
            <button
              type="button"
              onClick={onOpenPhoneConnect}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[var(--on-surface)] text-[13.5px] font-semibold transition-colors"
            >
              <Smartphone className="w-4 h-4" />
              <span>Connect Phone</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Sculpted Currently Playing Editorial Showcase Card */}
          {featuredTrack && (
            <section className="noma-card p-6 flex flex-col md:flex-row items-center gap-6">
              <button
                type="button"
                onClick={featuredIsCurrent ? onOpenNowPlaying : () => onPlayTrack(featuredTrack.id)}
                className="shrink-0 group relative"
              >
                <TrackArtwork
                  artPath={featuredTrack.artPath}
                  alt={featuredTrack.album}
                  size={156}
                  rounded="lg"
                  className="shadow-lg transition-transform duration-300 group-hover:scale-[1.02]"
                />
              </button>

              <div className="flex-1 min-w-0 w-full flex flex-col justify-between gap-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <span className="inline-block text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--on-surface-variant)] mb-1.5">
                      {featuredIsCurrent && player.isPlaying
                        ? 'Currently Playing'
                        : featuredIsCurrent
                          ? 'Paused'
                          : 'Ready to Play'}
                    </span>
                    <h2
                      onClick={featuredIsCurrent ? onOpenNowPlaying : () => onPlayTrack(featuredTrack.id)}
                      className="text-[24px] font-bold tracking-[-0.02em] text-[var(--on-surface)] truncate cursor-pointer hover:underline"
                    >
                      {featuredTrack.title}
                    </h2>
                    <p className="text-[14px] text-[var(--on-surface-variant)] truncate mt-0.5">
                      {featuredTrack.artist} · {featuredTrack.album}
                    </p>
                    <p className="text-[11.5px] font-medium text-[var(--on-surface-variant)]/80 mt-1.5">
                      {formatAudioSpec(featuredTrack)}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      if (featuredIsCurrent) {
                        onTogglePlay();
                      } else {
                        onPlayTrack(featuredTrack.id);
                      }
                    }}
                    className="w-12 h-12 shrink-0 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] flex items-center justify-center hover:opacity-90 active:scale-95 transition-all"
                    aria-label={featuredIsCurrent && player.isPlaying ? 'Pause' : 'Play'}
                  >
                    {featuredIsCurrent && player.isPlaying ? (
                      <Pause className="w-5 h-5 fill-current" />
                    ) : (
                      <Play className="w-5 h-5 fill-current ml-0.5" />
                    )}
                  </button>
                </div>

                {/* Inline 52-bar waveform */}
                <div className="flex items-center gap-3">
                  <span className="text-[11.5px] text-[var(--on-surface-variant)] tabular-nums w-10">
                    {formatDuration(featuredIsCurrent ? player.positionMs : 0)}
                  </span>
                  <WaveformScrubber
                    seedKey={featuredTrack.id}
                    bars={featuredIsCurrent ? player.waveform : undefined}
                    progress={featuredProgress}
                    isPlaying={Boolean(featuredIsCurrent && player.isPlaying)}
                    liveLevel={featuredIsCurrent ? player.liveLevel : 0}
                    height={30}
                    barCount={52}
                    onSeek={(f) => {
                      if (!featuredIsCurrent) {
                        onPlayTrack(featuredTrack.id);
                      } else if (featuredDuration > 0) {
                        onSeek(f * featuredDuration);
                      }
                    }}
                  />
                  <span className="text-[11.5px] text-[var(--on-surface-variant)] tabular-nums w-10 text-right">
                    {formatDuration(featuredDuration)}
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* Recently Played */}
          {recentlyPlayed.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-[18px] font-bold tracking-[-0.015em] text-[var(--on-surface)]">
                  Recently Played
                </h3>
                <span className="text-[12px] text-[var(--on-surface-variant)]">
                  {recentlyPlayed.length} tracks
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                {recentlyPlayed.map((track) => {
                  const active = player.currentTrack?.id === track.id;
                  return (
                    <button
                      key={track.id}
                      type="button"
                      onClick={() => onPlayTrack(track.id)}
                      className="noma-card p-3 flex items-center gap-3 text-left group hover:border-[var(--outline)]/40 transition-all"
                    >
                      <TrackArtwork
                        artPath={track.artPath}
                        alt={track.album}
                        size={52}
                        rounded="md"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13.5px] font-semibold text-[var(--on-surface)] truncate">
                          {track.title}
                        </div>
                        <div className="text-[12px] text-[var(--on-surface-variant)] truncate mt-0.5">
                          {track.artist}
                        </div>
                      </div>
                      <span
                        className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-opacity ${
                          active
                            ? 'bg-[var(--on-surface)] text-[var(--on-primary)] opacity-100'
                            : 'bg-[var(--surface-container)] text-[var(--on-surface)] opacity-0 group-hover:opacity-100'
                        }`}
                      >
                        {active && player.isPlaying ? (
                          <Pause className="w-3.5 h-3.5 fill-current" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Jump Back In — Editorial Albums Grid */}
          {jumpBackAlbums.length > 0 && (
            <section className="space-y-4">
              <h3 className="text-[18px] font-bold tracking-[-0.015em] text-[var(--on-surface)]">
                Jump Back In
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-5">
                {jumpBackAlbums.map((item) => (
                  <button
                    key={item.album}
                    type="button"
                    onClick={() => onOpenDetail({ kind: 'album', name: item.album })}
                    className="group text-left flex flex-col gap-2.5"
                  >
                    <div className="w-full aspect-square overflow-hidden rounded-xl bg-[var(--surface-container)]">
                      <TrackArtwork
                        artPath={item.artPath}
                        alt={item.album}
                        rounded="lg"
                        className="w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold text-[var(--on-surface)] truncate">
                        {item.album}
                      </div>
                      <div className="text-[12px] text-[var(--on-surface-variant)] truncate">
                        {item.artist}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
