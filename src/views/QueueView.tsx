import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  ListPlus,
  Trash2,
  X,
} from 'lucide-react';
import { formatDuration, type PlayerStateSnapshot } from '../types';
import { EqualizerBars, TrackArtwork } from '../components/TrackArtwork';

interface QueueViewProps {
  player: PlayerStateSnapshot;
  onJumpToIndex: (index: number) => void;
  onRemoveAt: (index: number) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onClearQueue: () => void;
  onSaveAsPlaylist: (name: string, trackIds: string[]) => void;
}

export function QueueView({
  player,
  onJumpToIndex,
  onRemoveAt,
  onReorder,
  onClearQueue,
  onSaveAsPlaylist,
}: QueueViewProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [playlistName, setPlaylistName] = useState('');

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!playlistName.trim() || player.queue.length === 0) return;
    onSaveAsPlaylist(
      playlistName.trim(),
      player.queue.map((t) => t.id),
    );
    setPlaylistName('');
    setSaving(false);
  };

  return (
    <div className="px-8 pt-8 pb-32 max-w-[1040px] mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--on-surface-variant)]">
            Playback Order
          </p>
          <h1 className="text-[30px] font-bold tracking-[-0.025em] text-[var(--on-surface)] mt-1">
            Queue
          </h1>
        </div>

        {player.queue.length > 0 && (
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSaving((s) => !s)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[13px] font-semibold text-[var(--on-surface)] transition-colors"
            >
              <ListPlus className="w-4 h-4" />
              <span>Save as Playlist</span>
            </button>
            <button
              type="button"
              onClick={onClearQueue}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[13px] font-semibold text-[var(--destructive)] transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
        )}
      </div>

      {saving && (
        <form onSubmit={handleSave} className="noma-card p-4 flex items-center gap-3">
          <input
            type="text"
            autoFocus
            value={playlistName}
            onChange={(e) => setPlaylistName(e.target.value)}
            placeholder="Name this queue playlist..."
            className="flex-1 bg-[var(--surface-container)] rounded-full px-4 py-2 text-[13.5px] text-[var(--on-surface)] placeholder:text-[var(--on-surface-variant)] focus:outline-none"
          />
          <button
            type="submit"
            className="px-4 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setSaving(false)}
            className="px-3 py-2 rounded-full text-[13px] text-[var(--on-surface-variant)]"
          >
            Cancel
          </button>
        </form>
      )}

      {player.queue.length === 0 ? (
        <div className="noma-card p-10 text-center space-y-2">
          <h2 className="text-[17px] font-bold text-[var(--on-surface)]">Queue is empty</h2>
          <p className="text-[13px] text-[var(--on-surface-variant)]">
            Play any album, playlist, or track from your library — then drag rows here to reorder.
          </p>
        </div>
      ) : (
        <div className="space-y-1">
          <p className="text-[12px] text-[var(--on-surface-variant)] pb-2">
            {player.queue.length} {player.queue.length === 1 ? 'track' : 'tracks'} · Drag any row to reorder
          </p>

          {player.queue.map((track, idx) => {
            const isCurrent = player.queueIndex === idx;
            const isDropTarget = overIndex === idx && dragIndex !== null && dragIndex !== idx;

            return (
              <div
                key={`${track.id}-${idx}`}
                draggable
                onDragStart={() => setDragIndex(idx)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOverIndex(idx);
                }}
                onDragLeave={() => {
                  if (overIndex === idx) setOverIndex(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragIndex !== null && dragIndex !== idx) {
                    onReorder(dragIndex, idx);
                  }
                  setDragIndex(null);
                  setOverIndex(null);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setOverIndex(null);
                }}
                onDoubleClick={() => onJumpToIndex(idx)}
                className={`group flex items-center gap-3 px-3 py-2.5 border-b border-[var(--divider)] rounded-lg transition-colors cursor-grab active:cursor-grabbing ${
                  isCurrent ? 'bg-[var(--surface-low)]' : 'hover:bg-[var(--surface-low)]/70'
                } ${isDropTarget ? 'border-t-2 border-t-[var(--on-surface)]' : ''}`}
              >
                <GripVertical className="w-4 h-4 text-[var(--on-surface-variant)]/60 shrink-0" />

                <button
                  type="button"
                  onClick={() => onJumpToIndex(idx)}
                  className="w-6 flex items-center justify-center shrink-0 text-[12px] text-[var(--on-surface-variant)] tabular-nums"
                >
                  {isCurrent ? <EqualizerBars playing={player.isPlaying} /> : idx + 1}
                </button>

                <TrackArtwork artPath={track.artPath} alt={track.album} size={42} rounded="sm" />

                <div className="min-w-0 flex-1" onClick={() => onJumpToIndex(idx)}>
                  <div
                    className={`text-[13.5px] truncate ${
                      isCurrent ? 'font-bold text-[var(--on-surface)]' : 'font-semibold text-[var(--on-surface)]'
                    }`}
                  >
                    {track.title}
                  </div>
                  <div className="text-[12px] text-[var(--on-surface-variant)] truncate">
                    {track.artist} · {track.album}
                  </div>
                </div>

                <span className="text-[12px] text-[var(--on-surface-variant)] tabular-nums">
                  {formatDuration(track.durationMs)}
                </span>

                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => onReorder(idx, idx - 1)}
                    className="p-1.5 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] disabled:opacity-25"
                    aria-label="Move up"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === player.queue.length - 1}
                    onClick={() => onReorder(idx, idx + 1)}
                    className="p-1.5 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] disabled:opacity-25"
                    aria-label="Move down"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveAt(idx)}
                    className="p-1.5 rounded-full text-[var(--on-surface-variant)] hover:text-[var(--destructive)]"
                    aria-label="Remove from queue"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
