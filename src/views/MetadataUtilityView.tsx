import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ImagePlus,
  Loader2,
  Music2,
  Save,
  Search,
  Sparkles,
} from 'lucide-react';
import { nomaApi, resolveArtworkUrl } from '../api/tauri';
import type { LibrarySnapshot, MetadataCandidate, Track } from '../types';
import { TrackArtwork } from '../components/TrackArtwork';

interface MetadataUtilityViewProps {
  library: LibrarySnapshot;
  onLibraryUpdated: (lib: LibrarySnapshot) => void;
}

const PROVIDERS = ['All', 'Apple Music', 'Deezer', 'MusicBrainz', 'TheAudioDB', 'LRCLIB'] as const;

export function MetadataUtilityView({
  library,
  onLibraryUpdated,
}: MetadataUtilityViewProps) {
  const localTracks = useMemo(
    () => library.tracks.filter((t) => t.source === 'local'),
    [library.tracks],
  );

  const [trackFilter, setTrackFilter] = useState('');
  const [onlyMissingMeta, setOnlyMissingMeta] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(localTracks[0]?.id ?? null);

  // Tag editor form fields
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [album, setAlbum] = useState('');
  const [albumArtist, setAlbumArtist] = useState('');
  const [genre, setGenre] = useState('');
  const [year, setYear] = useState('');
  const [trackNumber, setTrackNumber] = useState('');
  const [lyrics, setLyrics] = useState('');
  const [pendingCoverUrl, setPendingCoverUrl] = useState<string | null>(null);
  const [pendingCoverFile, setPendingCoverFile] = useState<string | null>(null);

  // Provider search state
  const [searchTitle, setSearchTitle] = useState('');
  const [searchArtist, setSearchArtist] = useState('');
  const [providerFilter, setProviderFilter] = useState<string>('All');
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<MetadataCandidate[]>([]);

  // Save state
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedTrack: Track | null = useMemo(
    () => localTracks.find((t) => t.id === selectedId) ?? localTracks[0] ?? null,
    [localTracks, selectedId],
  );

  // Sync form when selected track changes
  useEffect(() => {
    if (!selectedTrack) return;
    setTitle(selectedTrack.title);
    setArtist(selectedTrack.artist);
    setAlbum(selectedTrack.album);
    setAlbumArtist(selectedTrack.albumArtist ?? '');
    setGenre(selectedTrack.genre ?? '');
    setYear(selectedTrack.year ? String(selectedTrack.year) : '');
    setTrackNumber(selectedTrack.trackNumber ? String(selectedTrack.trackNumber) : '');
    setPendingCoverUrl(null);
    setPendingCoverFile(null);
    setSearchTitle(selectedTrack.title);
    setSearchArtist(selectedTrack.artist === 'Unknown Artist' ? '' : selectedTrack.artist);
    setCandidates([]);
    setFeedback(null);
    setError(null);

    nomaApi
      .readTrackEmbeddedLyrics(selectedTrack.id)
      .then((lyr) => setLyrics(lyr ?? ''))
      .catch(() => setLyrics(''));
  }, [selectedTrack?.id]);

  const filteredTracks = useMemo(() => {
    const q = trackFilter.trim().toLowerCase();
    return localTracks.filter((t) => {
      if (onlyMissingMeta) {
        const missing =
          !t.artPath ||
          t.artist === 'Unknown Artist' ||
          t.album === 'Unknown Album' ||
          !t.genre ||
          !t.year;
        if (!missing) return false;
      }
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
      );
    });
  }, [localTracks, trackFilter, onlyMissingMeta]);

  const visibleCandidates = useMemo(() => {
    if (providerFilter === 'All') return candidates;
    return candidates.filter((c) => c.provider === providerFilter);
  }, [candidates, providerFilter]);

  const handleSearchProviders = async () => {
    if (!searchTitle.trim() && !searchArtist.trim()) return;
    setSearching(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await nomaApi.searchMetadataProviders(
        searchTitle,
        searchArtist,
        album || undefined,
      );
      setCandidates(res);
      if (res.length === 0) {
        setFeedback('No matches returned from the 5 providers. Try simplifying the title or artist.');
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setSearching(false);
    }
  };

  const applyCandidate = (c: MetadataCandidate) => {
    if (c.title) setTitle(c.title);
    if (c.artist) setArtist(c.artist);
    if (c.album) setAlbum(c.album);
    if (c.albumArtist) setAlbumArtist(c.albumArtist);
    if (c.genre) setGenre(c.genre);
    if (c.year) setYear(String(c.year));
    if (c.trackNumber) setTrackNumber(String(c.trackNumber));
    if (c.coverUrl) {
      setPendingCoverUrl(c.coverUrl);
      setPendingCoverFile(null);
    }
    if (c.lyrics) {
      setLyrics(c.lyrics);
    }
    setFeedback(`Applied metadata from ${c.provider}. Review fields and click "Save Tags to File".`);
  };

  const handlePickLocalCover = async () => {
    const file = await nomaApi.pickImageFile();
    if (file) {
      setPendingCoverFile(file);
      setPendingCoverUrl(null);
    }
  };

  const handleSaveTags = async () => {
    if (!selectedTrack) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const parsedYear = year.trim() ? parseInt(year.trim(), 10) : null;
      const parsedTrackNo = trackNumber.trim() ? parseInt(trackNumber.trim(), 10) : null;
      const updatedLib = await nomaApi.saveTrackTags({
        trackId: selectedTrack.id,
        title: title.trim() || selectedTrack.title,
        artist: artist.trim() || selectedTrack.artist,
        album: album.trim() || selectedTrack.album,
        albumArtist: albumArtist.trim() || null,
        genre: genre.trim() || null,
        year: parsedYear && Number.isFinite(parsedYear) ? parsedYear : null,
        trackNumber: parsedTrackNo && Number.isFinite(parsedTrackNo) ? parsedTrackNo : null,
        lyrics: lyrics,
        coverUrl: pendingCoverUrl,
        coverFilePath: pendingCoverFile,
      });
      onLibraryUpdated(updatedLib);
      setPendingCoverUrl(null);
      setPendingCoverFile(null);
      setFeedback(`Saved embedded tags natively to ${selectedTrack.filePath}`);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const previewArtSrc =
    pendingCoverUrl ||
    (pendingCoverFile ? resolveArtworkUrl(pendingCoverFile) : null) ||
    resolveArtworkUrl(selectedTrack?.artPath);

  return (
    <div className="px-8 pt-8 pb-36 max-w-[1200px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--on-surface-variant)]">
            5 Keyless Providers · Native Lofty Writer
          </p>
          <h1 className="text-[30px] font-bold tracking-[-0.025em] text-[var(--on-surface)] mt-1">
            Metadata Utility
          </h1>
        </div>
        <div className="text-[12.5px] text-[var(--on-surface-variant)]">
          Apple Music · Deezer · MusicBrainz · TheAudioDB · LRCLIB
        </div>
      </div>

      {localTracks.length === 0 ? (
        <div className="noma-card p-10 text-center space-y-2">
          <div className="w-11 h-11 rounded-full bg-[var(--surface-container)] flex items-center justify-center mx-auto text-[var(--on-surface-variant)]">
            <Music2 className="w-5 h-5" />
          </div>
          <h2 className="text-[16px] font-bold text-[var(--on-surface)]">
            No local PC tracks to edit
          </h2>
          <p className="text-[13px] text-[var(--on-surface-variant)]">
            Add a local music directory in Settings (or pull tracks from your phone) to edit embedded tags.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left Pane: Local Tracks Picker */}
          <div className="xl:col-span-4 noma-card p-5 space-y-3.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--on-surface-variant)] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={trackFilter}
                onChange={(e) => setTrackFilter(e.target.value)}
                placeholder="Filter local tracks..."
                className="w-full pl-9 pr-3 py-2 rounded-full bg-[var(--surface-container)] text-[12.5px] text-[var(--on-surface)] outline-none"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-[var(--on-surface-variant)]">
                {filteredTracks.length} local track{filteredTracks.length === 1 ? '' : 's'}
              </span>
              <button
                type="button"
                onClick={() => setOnlyMissingMeta((v) => !v)}
                className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                  onlyMissingMeta
                    ? 'bg-[var(--on-surface)] text-[var(--on-primary)]'
                    : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                }`}
              >
                Missing tags / art
              </button>
            </div>

            <div className="divide-y divide-[var(--outline-variant)]/25 max-h-[640px] overflow-y-auto pr-1">
              {filteredTracks.slice(0, 200).map((t) => {
                const active = selectedTrack?.id === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedId(t.id)}
                    className={`w-full py-2.5 px-2.5 rounded-xl flex items-center gap-3 text-left transition-colors ${
                      active
                        ? 'bg-[var(--surface-container)]'
                        : 'hover:bg-[var(--surface-container)]/50'
                    }`}
                  >
                    <TrackArtwork artPath={t.artPath} alt={t.album} size={38} rounded="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold text-[var(--on-surface)] truncate">
                        {t.title}
                      </div>
                      <div className="text-[11.5px] text-[var(--on-surface-variant)] truncate">
                        {t.artist} · {t.codec}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Pane: Tag Editor + 5-Provider Lookup */}
          {selectedTrack && (
            <div className="xl:col-span-8 space-y-5">
              {/* Alerts */}
              {error && (
                <div className="rounded-2xl px-4 py-3 bg-[var(--destructive)]/12 border border-[var(--destructive)]/30 text-[13px] text-[var(--destructive)] flex items-center gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
              {feedback && (
                <div className="rounded-2xl px-4 py-3 bg-[var(--surface-container)] text-[13px] text-[var(--on-surface)] flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
                  <span className="truncate">{feedback}</span>
                </div>
              )}

              {/* Tag Editor Card */}
              <div className="noma-card p-6 space-y-5">
                <div className="flex flex-wrap items-start gap-5">
                  {/* Cover Art Preview + Replace */}
                  <div className="flex flex-col items-center gap-2.5 shrink-0">
                    <div className="w-28 h-28 rounded-xl overflow-hidden bg-[var(--surface-container)] flex items-center justify-center">
                      {previewArtSrc ? (
                        <img
                          src={previewArtSrc}
                          alt={album}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music2 className="w-8 h-8 text-[var(--on-surface-variant)]/50" />
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handlePickLocalCover}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[11.5px] font-semibold text-[var(--on-surface)] transition-colors"
                    >
                      <ImagePlus className="w-3.5 h-3.5" />
                      <span>Cover Image</span>
                    </button>
                  </div>

                  {/* Primary Tag Fields */}
                  <div className="flex-1 min-w-[260px] grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)] mb-1">
                        Title
                      </label>
                      <input
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13.5px] text-[var(--on-surface)] outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)] mb-1">
                        Artist
                      </label>
                      <input
                        type="text"
                        value={artist}
                        onChange={(e) => setArtist(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13.5px] text-[var(--on-surface)] outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)] mb-1">
                        Album
                      </label>
                      <input
                        type="text"
                        value={album}
                        onChange={(e) => setAlbum(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13.5px] text-[var(--on-surface)] outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)] mb-1">
                        Album Artist
                      </label>
                      <input
                        type="text"
                        value={albumArtist}
                        onChange={(e) => setAlbumArtist(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13.5px] text-[var(--on-surface)] outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)] mb-1">
                        Genre
                      </label>
                      <input
                        type="text"
                        value={genre}
                        onChange={(e) => setGenre(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13.5px] text-[var(--on-surface)] outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3 sm:col-span-2">
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)] mb-1">
                          Year
                        </label>
                        <input
                          type="number"
                          value={year}
                          onChange={(e) => setYear(e.target.value)}
                          placeholder="2024"
                          className="w-full px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13.5px] text-[var(--on-surface)] outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)] mb-1">
                          Track #
                        </label>
                        <input
                          type="number"
                          value={trackNumber}
                          onChange={(e) => setTrackNumber(e.target.value)}
                          placeholder="1"
                          className="w-full px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13.5px] text-[var(--on-surface)] outline-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Embedded Lyrics Field */}
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)] mb-1.5">
                    Embedded Lyrics (Plain or Synced LRC)
                  </label>
                  <textarea
                    rows={4}
                    value={lyrics}
                    onChange={(e) => setLyrics(e.target.value)}
                    placeholder="[00:12.40] Paste or fetch synced LRC / plain lyrics to embed into this audio file..."
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--surface-container)] text-[12.5px] text-[var(--on-surface)] outline-none resize-y leading-relaxed"
                  />
                </div>

                {/* Save Footer */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--outline-variant)]/30">
                  <span
                    className="text-[11.5px] text-[var(--on-surface-variant)] truncate max-w-[420px]"
                    title={selectedTrack.filePath}
                  >
                    {selectedTrack.filePath}
                  </span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveTags}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity"
                  >
                    {saving ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Save className="w-4 h-4" />
                    )}
                    <span>{saving ? 'Writing Tags…' : 'Save Tags to File'}</span>
                  </button>
                </div>
              </div>

              {/* 5-Provider Keyless Lookup Card */}
              <div className="noma-card p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[var(--on-surface)]" />
                  <h2 className="text-[15.5px] font-bold text-[var(--on-surface)]">
                    Online Metadata Lookup
                  </h2>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <input
                    type="text"
                    value={searchTitle}
                    onChange={(e) => setSearchTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSearchProviders();
                    }}
                    placeholder="Track title"
                    className="sm:col-span-5 px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13px] text-[var(--on-surface)] outline-none"
                  />
                  <input
                    type="text"
                    value={searchArtist}
                    onChange={(e) => setSearchArtist(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSearchProviders();
                    }}
                    placeholder="Artist name"
                    className="sm:col-span-4 px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13px] text-[var(--on-surface)] outline-none"
                  />
                  <button
                    type="button"
                    disabled={searching}
                    onClick={handleSearchProviders}
                    className="sm:col-span-3 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[12.5px] font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity"
                  >
                    {searching ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    <span>{searching ? 'Searching…' : 'Search All 5'}</span>
                  </button>
                </div>

                {/* Provider Filter Pills */}
                {candidates.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {PROVIDERS.map((prov) => {
                      const count =
                        prov === 'All'
                          ? candidates.length
                          : candidates.filter((c) => c.provider === prov).length;
                      return (
                        <button
                          key={prov}
                          type="button"
                          onClick={() => setProviderFilter(prov)}
                          className={`px-3 py-1 rounded-full text-[11.5px] font-semibold transition-colors ${
                            providerFilter === prov
                              ? 'bg-[var(--on-surface)] text-[var(--on-primary)]'
                              : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                          }`}
                        >
                          {prov} ({count})
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Results List */}
                {visibleCandidates.length > 0 && (
                  <div className="divide-y divide-[var(--outline-variant)]/25 max-h-[340px] overflow-y-auto pr-1">
                    {visibleCandidates.map((c, idx) => (
                      <div
                        key={`${c.provider}-${c.title}-${idx}`}
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-11 h-11 rounded-lg overflow-hidden bg-[var(--surface-container)] flex items-center justify-center shrink-0">
                            {c.coverUrl ? (
                              <img
                                src={c.coverUrl}
                                alt={c.album}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Music2 className="w-4 h-4 text-[var(--on-surface-variant)]/60" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--surface-container)] text-[var(--on-surface-variant)] shrink-0">
                                {c.provider}
                              </span>
                              <span className="text-[13px] font-semibold text-[var(--on-surface)] truncate">
                                {c.title}
                              </span>
                            </div>
                            <div className="text-[12px] text-[var(--on-surface-variant)] truncate mt-0.5">
                              {c.artist}
                              {c.album ? ` · ${c.album}` : ''}
                              {c.year ? ` · ${c.year}` : ''}
                              {c.genre ? ` · ${c.genre}` : ''}
                              {c.lyrics ? ' · Includes Lyrics' : ''}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => applyCandidate(c)}
                          className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--on-surface)] hover:text-[var(--on-primary)] text-[12px] font-semibold text-[var(--on-surface)] transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Apply</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
