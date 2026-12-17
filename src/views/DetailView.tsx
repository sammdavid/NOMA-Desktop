import { useMemo, useState } from 'react';
import { ArrowLeft, Pencil, Play, Shuffle, Trash2 } from 'lucide-react';
import {
  formatTotalDuration,
  type DetailTarget,
  type LibrarySnapshot,
  type PlayerStateSnapshot,
  type Track,
} from '../types';
import { resolveArtworkUrl } from '../api/tauri';
import { TrackArtwork } from '../components/TrackArtwork';
import { TrackRow } from '../components/TrackRow';

interface DetailViewProps {
  target: DetailTarget;
  library: LibrarySnapshot;
  player: PlayerStateSnapshot;
  onBack: () => void;
  onOpenDetail: (target: DetailTarget) => void;
  onPlayQueue: (trackIds: string[], startIndex?: number, shuffle?: boolean) => void;
  onToggleFavorite: (trackId: string) => void;
  onPlayNext: (trackId: string) => void;
  onAddToQueue: (trackId: string) => void;
  onAddToPlaylist: (playlistId: string, trackId: string) => void;
  onRemoveFromPlaylist: (playlistId: string, trackId: string) => void;
  onRenamePlaylist: (playlistId: string, newName: string) => void;
  onDeletePlaylist: (playlistId: string) => void;
}

export function DetailView({
  target,
  library,
  player,
  onBack,
  onOpenDetail,
  onPlayQueue,
  onToggleFavorite,
  onPlayNext,
  onAddToQueue,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onRenamePlaylist,
  onDeletePlaylist,
}: DetailViewProps) {
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  const favoriteSet = useMemo(() => new Set(library.favoriteIds), [library.favoriteIds]);

  const { title, subtitle, tracks, artPath, kindLabel, playlistId } = useMemo(() => {
    const trackMap = new Map<string, Track>();
    library.tracks.forEach((t) => trackMap.set(t.id, t));

    if (target.kind === 'album') {
      const list = library.tracks
        .filter((t) => t.album === target.name)
        .sort((a, b) => (a.trackNumber ?? 999) - (b.trackNumber ?? 999));
      const artists = Array.from(new Set(list.map((t) => t.albumArtist || t.artist)));
      const year = list.find((t) => t.year)?.year;
      return {
        title: target.name,
        subtitle: [artists.slice(0, 2).join(', '), year ? String(year) : null]
          .filter(Boolean)
          .join(' · '),
        tracks: list,
        artPath: list.find((t) => t.artPath)?.artPath ?? null,
        kindLabel: 'Album',
        playlistId: null as string | null,
      };
    }

    if (target.kind === 'artist') {
      const list = library.tracks.filter((t) => t.artist === target.name);
      const albumCount = new Set(list.map((t) => t.album)).size;
      return {
        title: target.name,
        subtitle: `${albumCount} ${albumCount === 1 ? 'album' : 'albums'} · ${list.length} tracks`,
        tracks: list,
        artPath: list.find((t) => t.artPath)?.artPath ?? null,
        kindLabel: 'Artist',
        playlistId: null as string | null,
      };
    }

    if (target.kind === 'genre') {
      const list = library.tracks.filter(
        (t) => (t.genre?.trim() || 'Uncategorized') === target.name,
      );
      return {
        title: target.name,
        subtitle: `${list.length} tracks`,
        tracks: list,
        artPath: list.find((t) => t.artPath)?.artPath ?? null,
        kindLabel: 'Genre',
        playlistId: null as string | null,
      };
    }

    if (target.kind === 'favorites') {
      const list = library.favoriteIds
        .map((id) => trackMap.get(id))
        .filter((t): t is Track => Boolean(t));
      return {
        title: 'Favorite Tracks',
        subtitle: `${list.length} saved tracks`,
        tracks: list,
        artPath: list.find((t) => t.artPath)?.artPath ?? null,
        kindLabel: 'Collection',
        playlistId: null as string | null,
      };
    }

    const pl = library.playlists.find((p) => p.id === target.id);
    const list = (pl?.trackIds ?? [])
      .map((id) => trackMap.get(id))
      .filter((t): t is Track => Boolean(t));
    const isEditablePlaylist = pl?.source === 'local';
    return {
      title: pl?.name ?? 'Playlist',
      subtitle: `${list.length} tracks${pl?.source === 'phone' ? ' · Phone' : ''}`,
      tracks: list,
      artPath: pl?.artPath ?? list.find((t) => t.artPath)?.artPath ?? null,
      kindLabel: pl?.source === 'phone' ? 'Phone Playlist' : 'Playlist',
      playlistId: isEditablePlaylist ? (pl?.id ?? null) : null,
    };
  }, [library, target]);

  const artistAlbums = useMemo(() => {
    if (target.kind !== 'artist') return [];
    const map = new Map<string, { name: string; artPath?: string | null; year?: number | null }>();
    for (const t of tracks) {
      if (!map.has(t.album)) {
        map.set(t.album, { name: t.album, artPath: t.artPath, year: t.year });
      }
    }
    return Array.from(map.values());
  }, [target.kind, tracks]);

  const totalDurationMs = useMemo(
    () => tracks.reduce((acc, t) => acc + t.durationMs, 0),
    [tracks],
  );
  const heroBgUrl = resolveArtworkUrl(artPath);

  return (
    <div className="relative min-h-full pb-32">
      {/* Dissolving Full-Width Hero Backdrop */}
      <div className="relative overflow-hidden">
        {heroBgUrl && (
          <div
            className="absolute inset-0 bg-cover bg-center scale-110 blur-3xl opacity-25 pointer-events-none"
            style={{ backgroundImage: `url("${heroBgUrl}")` }}
          />
        )}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'linear-gradient(180deg, rgba(0,0,0,0) 0%, var(--bg) 96%)',
          }}
        />

        <div className="relative px-8 pt-7 pb-8 max-w-[1280px] mx-auto">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--surface-container)]/90 text-[12.5px] font-semibold text-[var(--on-surface)] hover:bg-[var(--surface-high)] transition-colors mb-7"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back</span>
          </button>

          <div className="flex flex-col sm:flex-row items-start sm:items-end gap-7">
            <TrackArtwork
              artPath={artPath}
              alt={title}
              size={188}
              rounded={target.kind === 'artist' ? 'full' : 'lg'}
              className="shadow-2xl"
            />

            <div className="flex-1 min-w-0 space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--on-surface-variant)]">
                {kindLabel}
              </div>

              {renaming && playlistId ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renameDraft.trim()) {
                      onRenamePlaylist(playlistId, renameDraft.trim());
                    }
                    setRenaming(false);
                  }}
                  className="flex items-center gap-2 max-w-md"
                >
                  <input
                    type="text"
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    className="flex-1 px-4 py-2 rounded-full bg-[var(--surface-container)] text-[18px] font-bold text-[var(--on-surface)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold"
                  >
                    Save
                  </button>
                </form>
              ) : (
                <h1 className="text-[34px] font-bold tracking-[-0.025em] text-[var(--on-surface)] leading-tight">
                  {title}
                </h1>
              )}

              <p className="text-[13.5px] text-[var(--on-surface-variant)]">
                {subtitle}
                {totalDurationMs > 0 ? ` · ${formatTotalDuration(totalDurationMs)}` : ''}
              </p>

              {/* Action Pill Row */}
              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={tracks.length === 0}
                  onClick={() =>
                    onPlayQueue(
                      tracks.map((t) => t.id),
                      0,
                      false,
                    )
                  }
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13.5px] font-semibold hover:opacity-90 disabled:opacity-40 transition-opacity"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Play</span>
                </button>

                <button
                  type="button"
                  disabled={tracks.length === 0}
                  onClick={() =>
                    onPlayQueue(
                      tracks.map((t) => t.id),
                      0,
                      true,
                    )
                  }
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[var(--surface-container)] text-[var(--on-surface)] text-[13.5px] font-semibold hover:bg-[var(--surface-high)] disabled:opacity-40 transition-colors"
                >
                  <Shuffle className="w-4 h-4" />
                  <span>Shuffle</span>
                </button>

                {playlistId && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setRenameDraft(title);
                        setRenaming(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full bg-[var(--surface-container)] text-[var(--on-surface)] text-[13px] font-medium hover:bg-[var(--surface-high)] transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Rename</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onDeletePlaylist(playlistId);
                        onBack();
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full bg-[var(--surface-container)] text-[var(--destructive)] text-[13px] font-medium hover:bg-[var(--surface-high)] transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Artist Albums Strip */}
      {artistAlbums.length > 0 && (
        <div className="px-8 max-w-[1280px] mx-auto mb-8 space-y-3">
          <h2 className="text-[16px] font-bold text-[var(--on-surface)]">Albums</h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-4">
            {artistAlbums.map((alb) => (
              <button
                key={alb.name}
                type="button"
                onClick={() => onOpenDetail({ kind: 'album', name: alb.name })}
                className="group text-left flex flex-col gap-2"
              >
                <div className="w-full aspect-square rounded-xl overflow-hidden bg-[var(--surface-container)]">
                  <TrackArtwork
                    artPath={alb.artPath}
                    alt={alb.name}
                    rounded="lg"
                    className="w-full h-full group-hover:scale-[1.03] transition-transform"
                  />
                </div>
                <div className="text-[13px] font-semibold text-[var(--on-surface)] truncate">
                  {alb.name}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Unboxed Editorial Track List */}
      <div className="px-8 max-w-[1280px] mx-auto">
        {tracks.length === 0 ? (
          <div className="py-12 text-center text-[13.5px] text-[var(--on-surface-variant)]">
            No tracks in this collection yet.
          </div>
        ) : (
          tracks.map((track, idx) => (
            <TrackRow
              key={`${track.id}-${idx}`}
              track={track}
              index={idx}
              showArtwork={target.kind !== 'album'}
              showAlbum={target.kind !== 'album'}
              isCurrent={player.currentTrack?.id === track.id}
              isPlaying={player.isPlaying}
              isFavorite={favoriteSet.has(track.id)}
              playlists={library.playlists.filter((p) => p.source === 'local')}
              onPlay={() =>
                onPlayQueue(
                  tracks.map((t) => t.id),
                  idx,
                  false,
                )
              }
              onToggleFavorite={() => onToggleFavorite(track.id)}
              onPlayNext={() => onPlayNext(track.id)}
              onAddToQueue={() => onAddToQueue(track.id)}
              onAddToPlaylist={(plId) => onAddToPlaylist(plId, track.id)}
              onRemoveFromContext={
                playlistId
                  ? () => onRemoveFromPlaylist(playlistId, track.id)
                  : target.kind === 'favorites'
                    ? () => onToggleFavorite(track.id)
                    : undefined
              }
              removeContextLabel={
                target.kind === 'favorites' ? 'Remove from Favorites' : 'Remove from Playlist'
              }
            />
          ))
        )}
      </div>
    </div>
  );
}
