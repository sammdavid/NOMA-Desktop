import { useMemo, useRef, useState } from 'react';
import { generateDeterministicWaveform } from '../types';

interface WaveformScrubberProps {
  seedKey: string;
  bars?: number[];
  progress: number; // 0..1
  isPlaying: boolean;
  liveLevel?: number; // 0..1
  height?: number;
  barCount?: number;
  activeColor?: string;
  inactiveColor?: string;
  onSeek: (fraction: number) => void;
  onScrubPreview?: (fraction: number | null) => void;
}

export function WaveformScrubber({
  seedKey,
  bars,
  progress,
  isPlaying,
  liveLevel = 0,
  height = 28,
  barCount = 52,
  activeColor = 'var(--wave-active)',
  inactiveColor = 'var(--wave-inactive)',
  onSeek,
  onScrubPreview,
}: WaveformScrubberProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dragProgress, setDragProgress] = useState<number | null>(null);

  const normalizedBars = useMemo(() => {
    if (bars && bars.length === barCount) return bars;
    if (bars && bars.length > 0) {
      return Array.from({ length: barCount }, (_, idx) => {
        const mapped = Math.floor((idx / barCount) * bars.length);
        return bars[Math.min(bars.length - 1, mapped)];
      });
    }
    return generateDeterministicWaveform(seedKey || 'noma-idle', barCount);
  }, [bars, barCount, seedKey]);

  const effectiveProgress = Math.min(1, Math.max(0, dragProgress ?? progress));

  const computeFraction = (clientX: number): number => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const f = computeFraction(e.clientX);
    setDragProgress(f);
    onScrubPreview?.(f);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragProgress === null) return;
    const f = computeFraction(e.clientX);
    setDragProgress(f);
    onScrubPreview?.(f);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragProgress === null) return;
    const f = computeFraction(e.clientX);
    setDragProgress(null);
    onScrubPreview?.(null);
    onSeek(f);
  };

  const renderBars = (color: string) => (
    <div className="flex items-center justify-between w-full h-full gap-[2px]">
      {normalizedBars.map((amp, i) => {
        const barPos = i / Math.max(1, normalizedBars.length - 1);
        const distFromHead = Math.abs(barPos - effectiveProgress);
        const boost =
          isPlaying && distFromHead < 0.08
            ? 1 + liveLevel * 0.22 * (1 - distFromHead / 0.08)
            : 1;
        const pct = Math.min(100, Math.max(14, amp * 100 * boost));
        return (
          <span
            key={i}
            style={{
              height: `${pct}%`,
              backgroundColor: color,
              transition: dragProgress !== null ? 'none' : 'height 110ms ease-out',
            }}
            className="flex-1 max-w-[3.5px] min-w-[2px] rounded-full"
          />
        );
      })}
    </div>
  );

  return (
    <div
      ref={containerRef}
      style={{ height }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        setDragProgress(null);
        onScrubPreview?.(null);
      }}
      role="slider"
      aria-label="Audio waveform seek bar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(effectiveProgress * 100)}
      tabIndex={0}
      className="relative w-full cursor-pointer touch-none select-none group"
    >
      {/* Unplayed layer */}
      <div className="absolute inset-0">{renderBars(inactiveColor)}</div>
      {/* Smooth sub-pixel clipped played layer */}
      <div
        className="absolute inset-0"
        style={{
          clipPath: `inset(0 ${(1 - effectiveProgress) * 100}% 0 0)`,
        }}
      >
        {renderBars(activeColor)}
      </div>
    </div>
  );
}
