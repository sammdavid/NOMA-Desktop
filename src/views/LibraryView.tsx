import { useMemo, useState } from 'react';
import { Heart, ListMusic, Plus, Search, Smartphone, X } from 'lucide-react';
import type {
  DetailTarget,
  LibrarySnapshot,
  LibrarySubTab,
  PlayerStateSnapshot,
  Playlist,
  SourceFilter,
  Track,
} from '../types';
import { TrackArtwork } from '../components/TrackArtwork';
import { TrackRow } from '../components/TrackRow';

interface LibraryViewProps {
  library: LibrarySnapshot;
  editablePlaylists: Playlist[];
  player: PlayerStateSnapshot;
  subTab: LibrarySubTab;
  onChangeSubTab: (tab: LibrarySubTab) => void;
  sourceFilter: SourceFilter;
  onChangeSourceFilter: (filter: SourceFilter) => void;
  onOpenDetail: (target: DetailTarget) => void;
  onPlayQueue: (trackIds: string[], startIndex?: number, shuffle?: boolean) => void;
  onToggleFavorite: (trackId: string) => void;
  onPlayNext: (trackId: string) => void;
  onAddToQueue: (trackId: string) => void;
  onAddToPlaylist: (playlistId: string, trackId: string) => void;
  onCreatePlaylist: (name: string) => void;
}

const SUB_TABS: { id: LibrarySubTab; label: string }[] = [
  { id: 'playlists', label: 'Playlists' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'genres', label: 'Genres' },
  { id: 'tracks', label: 'Tracks' },
];

export function LibraryView({
  library,
  editablePlaylists,
  player,
  subTab,
  onChangeSubTab,
  sourceFilter,
  onChangeSourceFilter,
  onOpenDetail,
  onPlayQueue,
  onToggleFavorite,
  onPlayNext,
  onAddToQueue,
  onAddToPlaylist,
  onCreatePlaylist,
}: LibraryViewProps) {
  const [query, setQuery] = useState('');
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');

  const favoriteSet = useMemo(() => new Set(library.favoriteIds), [library.favoriteIds]);

  const filteredTracks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return library.tracks.filter((t) => {
      if (sourceFilter !== 'all' && t.source !== sourceFilter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q) ||
        (t.genre?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [library.tracks, query, sourceFilter]);

  const albums = useMemo(() => {
    const map = new Map<
      string,
      { name: string; artist: string; artPath?: string | null; year?: number | null; count: number }
    >();
    for (const t of filteredTracks) {
      const existing = map.get(t.album);
      if (existing) {
        existing.count += 1;
        if (!existing.artPath && t.artPath) existing.artPath = t.artPath;
      } else {
        map.set(t.album, {
          name: t.album,
          artist: t.albumArtist || t.artist,
          artPath: t.artPath,
          year: t.year,
          count: 1,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [filteredTracks]);

  const artists = useMemo(() => {
    const map = new Map<string, { name: string; artPath?: string | null; trackCount: number; albums: Set<string> }>();
    for (const t of filteredTracks) {
      const existing = map.get(t.artist);
      if (existing) {
        existing.trackCount += 1;
        existing.albums.add(t.album);
        if (!existing.artPath && t.artPath) existing.artPath = t.artPath;
      } else {
        map.set(t.artist, {
          name: t.artist,
          artPath: t.artPath,
          trackCount: 1,
          albums: new Set([t.album]),
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [filteredTracks]);

  const genres = useMemo(() => {
    const map = new Map<string, { name: string; count: number; artPath?: string | null }>();
    for (const t of filteredTracks) {
      const g = t.genre?.trim() || 'Uncategorized';
      const existing = map.get(g);
      if (existing) {
        existing.count += 1;
        if (!existing.artPath && t.artPath) existing.artPath = t.artPath;
      } else {
        map.set(g, { name: g, count: 1, artPath: t.artPath });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [filteredTracks]);

  const trackById = useMemo(() => {
    const map = new Map<string, Track>();
    library.tracks.forEach((t) => map.set(t.id, t));
    return map;
  }, [library.tracks]);

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistName.trim()) return;
    onCreatePlaylist(newPlaylistName.trim());
    setNewPlaylistName('');
    setCreatingPlaylist(false);
  };

  return (
    <div className="px-8 pt-8 pb-32 max-w-[1280px] mx-auto space-y-6">
      {/* Header + Search + Source Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--on-surface-variant)]">
            Collection
          </p>
          <h1 className="text-[30px] font-bold tracking-[-0.025em] text-[var(--on-surface)] mt-1">
            Library
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Source filter pills */}
          <div className="inline-flex items-center p-1 rounded-full bg-[var(--surface-container)]">
            {(['all', 'local', 'phone'] as const).map((src) => (
              <button
                key={src}
                type="button"
                onClick={() => onChangeSourceFilter(src)}
                className={`px-3 py-1 rounded-full text-[12px] font-semibold transition-colors ${
                  sourceFilter === src
                    ? 'bg-[var(--on-surface)] text-[var(--on-primary)]'
                    : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                }`}
              >
                {src === 'all' ? 'All' : src === 'local' ? 'PC Local' : 'Phone'}
              </button>
            ))}
          </div>

          {/* Search input */}
          <div className="relative w-64">
            <Search className="w-4 h-4 text-[var(--on-surface-variant)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter library..."
              className="w-full pl-9 pr-8 py-2 rounded-full bg-[var(--surface-container)] text-[13px] text-[var(--on-surface)] placeholder:text-[var(--on-surface-variant)] focus:outline-none focus:ring-1 focus:ring-[var(--outline)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Category Pills */}
      <div className="flex items-center justify-between gap-4 border-b border-[var(--divider)] pb-4">
        <div className="flex flex-wrap items-center gap-2">
          {SUB_TABS.map((t) => {
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onChangeSubTab(t.id)}
                className={`px-4 py-1.5 rounded-full text-[13px] font-semibold transition-colors ${
                  active
                    ? 'bg-[var(--on-surface)] text-[var(--on-primary)]'
                    : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {subTab === 'playlists' && (
          <button
            type="button"
            onClick={() => setCreatingPlaylist((v) => !v)}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[13px] font-semibold text-[var(--on-surface)] transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>New Playlist</span>
          </button>
        )}
      </div>

      {/* Inline Create Playlist Form */}
      {creatingPlaylist && subTab === 'playlists' && (
        <form onSubmit={handleCreateSubmit} className="noma-card p-4 flex items-center gap-3">
          <input
            type="text"
            autoFocus
            value={newPlaylistName}
            onChange={(e) => setNewPlaylistName(e.target.value)}
            placeholder="Playlist name..."
            className="flex-1 bg-[var(--surface-container)] rounded-full px-4 py-2 text-[13.5px] text-[var(--on-surface)] placeholder:text-[var(--on-surface-variant)] focus:outline-none"
          />
          <button
            type="submit"
            className="px-4 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => setCreatingPlaylist(false)}
            className="px-3 py-2 rounded-full text-[13px] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]"
          >
            Cancel
          </button>
        </form>
      )}

      {/* PLAYLISTS TAB */}
      {subTab === 'playlists' && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-5">
          {/* Favorites smart card */}
          <button
            type="button"
            onClick={() => onOpenDetail({ kind: 'favorites' })}
            className="group text-left flex flex-col gap-2.5"
          >
            <div className="w-full aspect-square rounded-xl noma-card flex flex-col items-center justify-center gap-2">
              <Heart className="w-9 h-9 text-[var(--on-surface)] fill-current opacity-85 group-hover:scale-105 transition-transform" />
              <span className="text-[11px] font-semibold uppercase tracking-widest text-[var(--on-surface-variant)]">
                Favorites
              </span>
            </div>
            <div>
              <div className="text-[13.5px] font-semibold text-[var(--on-surface)]">
                Favorite Tracks
              </div>
              <div className="text-[12px] text-[var(--on-surface-variant)]">
                {library.favoriteIds.length} tracks
              </div>
            </div>
          </button>

          {library.playlists
            .filter((pl) => {
              if (sourceFilter !== 'all' && pl.source !== sourceFilter) return false;
              const q = query.trim().toLowerCase();
              return !q || pl.name.toLowerCase().includes(q);
            })
            .map((pl) => {
              const firstArt =
                pl.artPath ??
                pl.trackIds
                  .map((id) => trackById.get(id)?.artPath)
                  .find((a): a is string => Boolean(a));
              return (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => onOpenDetail({ kind: 'playlist', id: pl.id })}
                  className="group text-left flex flex-col gap-2.5"
                >
                  <div className="w-full aspect-square rounded-xl overflow-hidden bg-[var(--surface-container)] flex items-center justify-center">
                    {firstArt ? (
                      <TrackArtwork
                        artPath={firstArt}
                        alt={pl.name}
                        rounded="lg"
                        className="w-full h-full group-hover:scale-[1.03] transition-transform duration-300"
                      />
                    ) : (
                      <ListMusic className="w-9 h-9 text-[var(--on-surface-variant)] opacity-50" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-semibold text-[var(--on-surface)] truncate">
                      {pl.name}
                    </div>
                    <div className="text-[12px] text-[var(--on-surface-variant)] flex items-center gap-1.5">
                      <span>{pl.trackIds.length} tracks</span>
                      {pl.source === 'phone' && (
                        <span className="inline-flex items-center gap-0.5 text-[11px]">
                          · <Smartphone className="w-2.5 h-2.5 inline" /> Phone
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
        </div>
      )}

      {/* ALBUMS TAB */}
      {subTab === 'albums' && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-5">
          {albums.map((alb) => (
            <button
              key={alb.name}
              type="button"
              onClick={() => onOpenDetail({ kind: 'album', name: alb.name })}
              className="group text-left flex flex-col gap-2.5"
            >
              <div className="w-full aspect-square rounded-xl overflow-hidden bg-[var(--surface-container)]">
                <TrackArtwork
                  artPath={alb.artPath}
                  alt={alb.name}
                  rounded="lg"
                  className="w-full h-full group-hover:scale-[1.03] transition-transform duration-300"
                />
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold text-[var(--on-surface)] truncate">
                  {alb.name}
                </div>
                <div className="text-[12px] text-[var(--on-surface-variant)] truncate">
                  {alb.artist}
                  {alb.year ? ` · ${alb.year}` : ''}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* ARTISTS TAB — Circular Editorial Portraits */}
      {subTab === 'artists' && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6">
          {artists.map((artist) => (
            <button
              key={artist.name}
              type="button"
              onClick={() => onOpenDetail({ kind: 'artist', name: artist.name })}
              className="group flex flex-col items-center text-center gap-3"
            >
              <div className="w-36 h-36 rounded-full overflow-hidden bg-[var(--surface-container)]">
                <TrackArtwork
                  artPath={artist.artPath}
                  alt={artist.name}
                  rounded="full"
                  className="w-full h-full group-hover:scale-[1.04] transition-transform duration-300"
                />
              </div>
              <div className="min-w-0 w-full">
                <div className="text-[13.5px] font-semibold text-[var(--on-surface)] truncate">
                  {artist.name}
                </div>
                <div className="text-[12px] text-[var(--on-surface-variant)]">
                  {artist.albums.size} {artist.albums.size === 1 ? 'album' : 'albums'} ·{' '}
                  {artist.trackCount} tracks
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* GENRES TAB */}
      {subTab === 'genres' && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
          {genres.map((g) => (
            <button
              key={g.name}
              type="button"
              onClick={() => onOpenDetail({ kind: 'genre', name: g.name })}
              className="noma-card p-5 text-left flex items-center justify-between gap-3 hover:border-[var(--outline)]/40 transition-colors"
            >
              <div className="min-w-0">
                <div className="text-[15px] font-bold text-[var(--on-surface)] truncate">
                  {g.name}
                </div>
                <div className="text-[12px] text-[var(--on-surface-variant)] mt-0.5">
                  {g.count} {g.count === 1 ? 'track' : 'tracks'}
                </div>
              </div>
              <TrackArtwork artPath={g.artPath} alt={g.name} size={46} rounded="md" />
            </button>
          ))}
        </div>
      )}

      {/* TRACKS TAB — Unboxed Editorial List */}
      {subTab === 'tracks' && (
        <div>
          {filteredTracks.length === 0 ? (
            <p className="py-12 text-center text-[13.5px] text-[var(--on-surface-variant)]">
              No tracks match your filter.
            </p>
          ) : (
            filteredTracks.map((track, idx) => (
              <TrackRow
                key={track.id}
                track={track}
                index={idx}
                isCurrent={player.currentTrack?.id === track.id}
                isPlaying={player.isPlaying}
                isFavorite={favoriteSet.has(track.id)}
                playlists={editablePlaylists}
                onPlay={() =>
                  onPlayQueue(
                    filteredTracks.map((t) => t.id),
                    idx,
                  )
                }
                onToggleFavorite={() => onToggleFavorite(track.id)}
                onPlayNext={() => onPlayNext(track.id)}
                onAddToQueue={() => onAddToQueue(track.id)}
                onAddToPlaylist={(plId) => onAddToPlaylist(plId, track.id)}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}
