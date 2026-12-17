import { ArrowLeftRight, Sparkles } from 'lucide-react';

export function TransferShellView() {
  return (
    <div className="px-8 pt-8 pb-32 max-w-[840px] mx-auto space-y-6">
      <div>
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--on-surface-variant)]">
          Phase 4
        </p>
        <h1 className="text-[30px] font-bold tracking-[-0.025em] text-[var(--on-surface)] mt-1">
          Transfer
        </h1>
      </div>

      <div className="noma-card p-7 space-y-4">
        <div className="w-11 h-11 rounded-full bg-[var(--surface-container)] flex items-center justify-center text-[var(--on-surface)]">
          <ArrowLeftRight className="w-5 h-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-[17px] font-bold text-[var(--on-surface)]">
            2-Way Wireless Music Transfer arrives in Phase 4
          </h2>
          <p className="text-[13.5px] text-[var(--on-surface-variant)] leading-relaxed">
            Drag and drop tracks or album folders from PC straight into your phone&apos;s MediaStore,
            or pull tracks, albums, and playlists from your phone to local storage.
          </p>
        </div>
      </div>
    </div>
  );
}

export function MetadataShellView() {
  return (
    <div className="px-8 pt-8 pb-32 max-w-[840px] mx-auto space-y-6">
      <div>
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--on-surface-variant)]">
          Phase 4
        </p>
        <h1 className="text-[30px] font-bold tracking-[-0.025em] text-[var(--on-surface)] mt-1">
          Metadata Utility
        </h1>
      </div>

      <div className="noma-card p-7 space-y-4">
        <div className="w-11 h-11 rounded-full bg-[var(--surface-container)] flex items-center justify-center text-[var(--on-surface)]">
          <Sparkles className="w-5 h-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-[17px] font-bold text-[var(--on-surface)]">
            Tag Editor &amp; Synced Lyrics arrive in Phase 4
          </h2>
          <p className="text-[13.5px] text-[var(--on-surface-variant)] leading-relaxed">
            Enrich embedded audio tags and cover art via Apple Music, Deezer, MusicBrainz,
            TheAudioDB, and LRCLIB — written natively with Rust lofty.
          </p>
        </div>
      </div>
    </div>
  );
}
