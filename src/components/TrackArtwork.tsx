import { useState } from 'react';
import { Disc3 } from 'lucide-react';
import { resolveArtworkUrl } from '../api/tauri';

interface TrackArtworkProps {
  artPath?: string | null;
  alt: string;
  size?: number;
  rounded?: 'sm' | 'md' | 'lg' | 'full';
  className?: string;
}

export function TrackArtwork({
  artPath,
  alt,
  size,
  rounded = 'md',
  className = '',
}: TrackArtworkProps) {
  const [failed, setFailed] = useState(false);
  const url = failed ? null : resolveArtworkUrl(artPath);

  const radiusClass =
    rounded === 'full'
      ? 'rounded-full'
      : rounded === 'lg'
        ? 'rounded-xl'
        : rounded === 'sm'
          ? 'rounded-md'
          : 'rounded-lg';

  const style = size ? { width: size, height: size } : undefined;

  if (url) {
    return (
      <img
        src={url}
        alt={alt}
        style={style}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`object-cover shrink-0 bg-[var(--surface-container)] ${radiusClass} ${className}`}
      />
    );
  }

  return (
    <div
      style={style}
      className={`shrink-0 flex items-center justify-center bg-[var(--surface-container)] text-[var(--on-surface-variant)] ${radiusClass} ${className}`}
      aria-label={alt}
    >
      <Disc3 className="w-[42%] h-[42%] opacity-45" strokeWidth={1.5} />
    </div>
  );
}

export function EqualizerBars({ playing }: { playing: boolean }) {
  return (
    <span className="inline-flex items-end gap-[2px] h-3.5 w-3.5 justify-center">
      <span
        className={`w-[2.5px] rounded-full bg-[var(--on-surface)] ${playing ? 'eq-bar-1 h-full' : 'h-1.5 opacity-60'}`}
      />
      <span
        className={`w-[2.5px] rounded-full bg-[var(--on-surface)] ${playing ? 'eq-bar-2 h-full' : 'h-2.5 opacity-60'}`}
      />
      <span
        className={`w-[2.5px] rounded-full bg-[var(--on-surface)] ${playing ? 'eq-bar-3 h-full' : 'h-1 opacity-60'}`}
      />
    </span>
  );
}
