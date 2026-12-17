import { useEffect, useRef, useState } from 'react';
import {
  Heart,
  ListEnd,
  ListPlus,
  MoreVertical,
  Play,
  SkipForward,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { formatDuration, type Playlist, type Track } from '../types';
import { EqualizerBars, TrackArtwork } from './TrackArtwork';

interface TrackRowProps {
  track: Track;
  index: number;
  showArtwork?: boolean;
  showAlbum?: boolean;
  isCurrent: boolean;
  isPlaying: boolean;
  isFavorite: boolean;
  playlists: Playlist[];
  onPlay: () => void;
  onToggleFavorite: () => void;
  onPlayNext: () => void;
  onAddToQueue: () => void;
  onAddToPlaylist: (playlistId: string) => void;
  onRemoveFromContext?: () => void;
  removeContextLabel?: string;
}

export function TrackRow({
  track,
  index,
  showArtwork = true,
  showAlbum = true,
  isCurrent,
  isPlaying,
  isFavorite,
  playlists,
  onPlay,
  onToggleFavorite,
  onPlayNext,
  onAddToQueue,
  onAddToPlaylist,
  onRemoveFromContext,
  removeContextLabel = 'Remove from playlist',
}: TrackRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [playlistPicker, setPlaylistPicker] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setPlaylistPicker(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  return (
    <div
      onDoubleClick={onPlay}
      className="group relative flex items-center gap-3.5 px-3 py-2.5 border-b border-[var(--divider)] hover:bg-[var(--surface-low)] transition-colors cursor-pointer"
    >
      {/* Index / Play / Equalizer */}
      <button
        type="button"
        onClick={onPlay}
        className="w-7 flex items-center justify-center shrink-0 text-xs font-medium text-[var(--on-surface-variant)]"
        aria-label={`Play ${track.title}`}
      >
        {isCurrent ? (
          <EqualizerBars playing={isPlaying} />
        ) : (
          <>
            <span className="group-hover:hidden tabular-nums">
              {track.trackNumber ?? index + 1}
            </span>
            <Play
              className="hidden group-hover:block w-3.5 h-3.5 fill-current text-[var(--on-surface)]"
            />
          </>
        )}
      </button>

      {/* Optional thumbnail */}
      {showArtwork && (
        <TrackArtwork artPath={track.artPath} alt={track.album} size={42} rounded="sm" />
      )}

      {/* Title & Artist */}
      <div className="min-w-0 flex-1" onClick={onPlay}>
        <div
          className={`text-[14px] truncate ${
            isCurrent
              ? 'font-bold text-[var(--on-surface)]'
              : 'font-semibold text-[var(--on-surface)]'
          }`}
        >
          {track.title}
        </div>
        <div className="text-[12px] text-[var(--on-surface-variant)] truncate">
          {track.artist}
        </div>
      </div>

      {/* Album column (wide screens) */}
      {showAlbum && (
        <div className="hidden lg:block w-48 text-[12.5px] text-[var(--on-surface-variant)] truncate">
          {track.album}
        </div>
      )}

      {/* Subtle Source + Codec badges */}
      {track.source === 'phone' && (
        <span
          className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--surface-container)] text-[var(--on-surface-variant)] shrink-0"
          title="Streaming from paired Android phone"
        >
          <Smartphone className="w-2.5 h-2.5" />
          <span>Phone</span>
        </span>
      )}
      <span className="hidden md:inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold tracking-wide bg-[var(--surface-container)] text-[var(--on-surface-variant)] shrink-0">
        {track.codec}
      </span>

      {/* Favorite toggle */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleFavorite();
        }}
        className={`p-1.5 rounded-full transition-colors ${
          isFavorite
            ? 'text-[var(--on-surface)]'
            : 'text-[var(--on-surface-variant)] opacity-0 group-hover:opacity-100 hover:text-[var(--on-surface)]'
        }`}
        aria-label={isFavorite ? 'Remove favorite' : 'Favorite track'}
      >
        <Heart className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
      </button>

      {/* Duration */}
      <span className="w-11 text-right text-[12px] text-[var(--on-surface-variant)] tabular-nums shrink-0">
        {formatDuration(track.durationMs)}
      </span>

      {/* Clean 3-dot MoreVert menu */}
      <div className="relative" ref={menuRef}>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setMenuOpen((o) => !o);
            setPlaylistPicker(false);
          }}
          className="p-1.5 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-colors"
          aria-label="Track options"
        >
          <MoreVertical className="w-4 h-4" />
        </button>

        {menuOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-9 z-40 w-52 rounded-2xl bg-[var(--surface-lowest)] border border-[var(--outline-variant)]/50 shadow-2xl py-1.5 text-[13px]"
          >
            {!playlistPicker ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onPlayNext();
                    setMenuOpen(false);
                  }}
                  className="w-full px-3.5 py-2 flex items-center gap-2.5 hover:bg-[var(--surface-container)] text-left"
                >
                  <SkipForward className="w-4 h-4 text-[var(--on-surface-variant)]" />
                  <span>Play Next</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onAddToQueue();
                    setMenuOpen(false);
                  }}
                  className="w-full px-3.5 py-2 flex items-center gap-2.5 hover:bg-[var(--surface-container)] text-left"
                >
                  <ListEnd className="w-4 h-4 text-[var(--on-surface-variant)]" />
                  <span>Add to Queue</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPlaylistPicker(true)}
                  className="w-full px-3.5 py-2 flex items-center gap-2.5 hover:bg-[var(--surface-container)] text-left"
                >
                  <ListPlus className="w-4 h-4 text-[var(--on-surface-variant)]" />
                  <span>Add to Playlist</span>
                </button>
                {onRemoveFromContext && (
                  <button
                    type="button"
                    onClick={() => {
                      onRemoveFromContext();
                      setMenuOpen(false);
                    }}
                    className="w-full px-3.5 py-2 flex items-center gap-2.5 hover:bg-[var(--surface-container)] text-left text-[var(--destructive)]"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>{removeContextLabel}</span>
                  </button>
                )}
              </>
            ) : (
              <div>
                <div className="px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)]">
                  Choose Playlist
                </div>
                {playlists.length === 0 ? (
                  <div className="px-3.5 py-2 text-[12px] text-[var(--on-surface-variant)]">
                    No playlists yet
                  </div>
                ) : (
                  playlists.map((pl) => (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => {
                        onAddToPlaylist(pl.id);
                        setMenuOpen(false);
                        setPlaylistPicker(false);
                      }}
                      className="w-full px-3.5 py-2 text-left hover:bg-[var(--surface-container)] truncate"
                    >
                      {pl.name}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
