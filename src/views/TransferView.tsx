import { useEffect, useMemo, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Disc3,
  FileAudio,
  FolderInput,
  FolderOpen,
  ListMusic,
  Loader2,
  Search,
  Smartphone,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { isTauriRuntime, nomaApi } from '../api/tauri';
import {
  formatBytes,
  type LibrarySnapshot,
  type PhoneConnectionStatus,
  type Track,
  type TransferSnapshot,
} from '../types';
import { TrackArtwork } from '../components/TrackArtwork';

interface TransferViewProps {
  library: LibrarySnapshot;
  phoneStatus: PhoneConnectionStatus;
  transfers: TransferSnapshot;
  onTransfersChange: (snap: TransferSnapshot) => void;
  onOpenPhoneConnect: () => void;
}

type DirectionTab = 'pc_to_phone' | 'phone_to_pc';
type PullBrowseTab = 'albums' | 'playlists' | 'tracks';

export function TransferView({
  library,
  phoneStatus,
  transfers,
  onTransfersChange,
  onOpenPhoneConnect,
}: TransferViewProps) {
  const [directionTab, setDirectionTab] = useState<DirectionTab>('pc_to_phone');
  const [phoneTargetSubDir, setPhoneTargetSubDir] = useState('Music/Noma');
  const [preserveAlbumFolders, setPreserveAlbumFolders] = useState(true);

  const [pcDestDir, setPcDestDir] = useState(library.musicDirs[0] ?? '');
  const [organizeByAlbum, setOrganizeByAlbum] = useState(true);
  const [pullTab, setPullTab] = useState<PullBrowseTab>('albums');

  const [searchQuery, setSearchQuery] = useState('');
  const [isDragHovering, setIsDragHovering] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!pcDestDir && library.musicDirs.length > 0) {
      setPcDestDir(library.musicDirs[0]);
    }
  }, [library.musicDirs, pcDestDir]);

  // Native Tauri v2 OS drag-and-drop listener (receives real file & folder paths from Windows Explorer)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'enter' || event.payload.type === 'over') {
          setIsDragHovering(true);
        } else if (event.payload.type === 'leave') {
          setIsDragHovering(false);
        } else if (event.payload.type === 'drop') {
          setIsDragHovering(false);
          const droppedPaths = event.payload.paths;
          if (!droppedPaths || droppedPaths.length === 0) return;
          if (!phoneStatus.connected) {
            setErrorMessage('Connect your phone first before dropping files to upload.');
            return;
          }
          setErrorMessage(null);
          setStatusMessage(null);
          nomaApi
            .uploadPathsToPhone(droppedPaths, phoneTargetSubDir)
            .then((snap) => {
              onTransfersChange(snap);
              setStatusMessage(`Queued ${droppedPaths.length} dropped item(s) for phone upload.`);
            })
            .catch((err) => setErrorMessage(String(err)));
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, [phoneStatus.connected, phoneTargetSubDir, onTransfersChange]);

  const localTracks = useMemo(
    () => library.tracks.filter((t) => t.source === 'local'),
    [library.tracks],
  );
  const phoneTracks = useMemo(
    () => library.tracks.filter((t) => t.source === 'phone'),
    [library.tracks],
  );
  const phonePlaylists = useMemo(
    () => library.playlists.filter((p) => p.source === 'phone'),
    [library.playlists],
  );

  const q = searchQuery.trim().toLowerCase();

  const localAlbums = useMemo(() => {
    const map = new Map<string, { name: string; artist: string; artPath?: string | null; tracks: Track[] }>();
    for (const t of localTracks) {
      const key = t.album.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.tracks.push(t);
        if (!existing.artPath && t.artPath) existing.artPath = t.artPath;
      } else {
        map.set(key, {
          name: t.album,
          artist: t.albumArtist || t.artist,
          artPath: t.artPath,
          tracks: [t],
        });
      }
    }
    return Array.from(map.values())
      .filter(
        (a) =>
          !q ||
          a.name.toLowerCase().includes(q) ||
          a.artist.toLowerCase().includes(q),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [localTracks, q]);

  const phoneAlbums = useMemo(() => {
    const map = new Map<string, { name: string; artist: string; artPath?: string | null; tracks: Track[] }>();
    for (const t of phoneTracks) {
      const key = t.album.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.tracks.push(t);
        if (!existing.artPath && t.artPath) existing.artPath = t.artPath;
      } else {
        map.set(key, {
          name: t.album,
          artist: t.albumArtist || t.artist,
          artPath: t.artPath,
          tracks: [t],
        });
      }
    }
    return Array.from(map.values())
      .filter(
        (a) =>
          !q ||
          a.name.toLowerCase().includes(q) ||
          a.artist.toLowerCase().includes(q),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [phoneTracks, q]);

  const filteredPhonePlaylists = useMemo(
    () => phonePlaylists.filter((p) => !q || p.name.toLowerCase().includes(q)),
    [phonePlaylists, q],
  );

  const filteredPhoneTracks = useMemo(
    () =>
      phoneTracks.filter(
        (t) =>
          !q ||
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          t.album.toLowerCase().includes(q),
      ),
    [phoneTracks, q],
  );

  const handlePickFilesUpload = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    const paths = await nomaApi.pickAudioFiles();
    if (paths.length === 0) return;
    try {
      const snap = await nomaApi.uploadPathsToPhone(paths, phoneTargetSubDir);
      onTransfersChange(snap);
      setStatusMessage(`Queued ${paths.length} audio file(s) to send to phone.`);
    } catch (err) {
      setErrorMessage(String(err));
    }
  };

  const handlePickFoldersUpload = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    const paths = await nomaApi.pickFoldersForUpload();
    if (paths.length === 0) return;
    try {
      const snap = await nomaApi.uploadPathsToPhone(paths, phoneTargetSubDir);
      onTransfersChange(snap);
      setStatusMessage(`Queued folder(s) for upload to ${phoneTargetSubDir}.`);
    } catch (err) {
      setErrorMessage(String(err));
    }
  };

  const handleSendLocalTracks = async (trackIds: string[], label: string) => {
    if (trackIds.length === 0) return;
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const snap = await nomaApi.uploadTracksToPhone(
        trackIds,
        phoneTargetSubDir,
        preserveAlbumFolders,
      );
      onTransfersChange(snap);
      setStatusMessage(`Sending ${label} (${trackIds.length} track${trackIds.length === 1 ? '' : 's'}) to phone.`);
    } catch (err) {
      setErrorMessage(String(err));
    }
  };

  const handlePickPcDest = async () => {
    const dir = await nomaApi.pickMusicDirectory();
    if (dir) setPcDestDir(dir);
  };

  const handlePullPhoneTracks = async (trackIds: string[], label: string) => {
    if (trackIds.length === 0) return;
    setErrorMessage(null);
    setStatusMessage(null);
    let dest = pcDestDir.trim();
    if (!dest) {
      const picked = await nomaApi.pickMusicDirectory();
      if (!picked) return;
      dest = picked;
      setPcDestDir(picked);
    }
    try {
      const snap = await nomaApi.downloadPhoneTracks(trackIds, dest, organizeByAlbum);
      onTransfersChange(snap);
      setStatusMessage(`Pulling ${label} (${trackIds.length} track${trackIds.length === 1 ? '' : 's'}) to PC.`);
    } catch (err) {
      setErrorMessage(String(err));
    }
  };

  return (
    <div className="px-8 pt-8 pb-36 max-w-[1120px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--on-surface-variant)]">
            2-Way Wireless Sync
          </p>
          <h1 className="text-[30px] font-bold tracking-[-0.025em] text-[var(--on-surface)] mt-1">
            Transfer
          </h1>
        </div>

        {/* Direction Switcher Pills */}
        <div className="inline-flex items-center p-1 rounded-full bg-[var(--surface-container)]">
          <button
            type="button"
            onClick={() => {
              setDirectionTab('pc_to_phone');
              setSearchQuery('');
            }}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-[13px] font-semibold transition-colors ${
              directionTab === 'pc_to_phone'
                ? 'bg-[var(--on-surface)] text-[var(--on-primary)]'
                : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
            }`}
          >
            <ArrowUpFromLine className="w-3.5 h-3.5" />
            <span>PC → Phone</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setDirectionTab('phone_to_pc');
              setSearchQuery('');
            }}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-[13px] font-semibold transition-colors ${
              directionTab === 'phone_to_pc'
                ? 'bg-[var(--on-surface)] text-[var(--on-primary)]'
                : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
            }`}
          >
            <ArrowDownToLine className="w-3.5 h-3.5" />
            <span>Phone → PC</span>
          </button>
        </div>
      </div>

      {/* Disconnected Banner */}
      {!phoneStatus.connected && (
        <div className="noma-card p-6 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-11 h-11 rounded-full bg-[var(--surface-container)] flex items-center justify-center text-[var(--on-surface)]">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-[15.5px] font-bold text-[var(--on-surface)]">
                No phone connected
              </h2>
              <p className="text-[13px] text-[var(--on-surface-variant)] mt-0.5">
                Pair with Noma Android over local Wi-Fi or USB to send and pull lossless audio.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenPhoneConnect}
            className="px-5 py-2.5 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold hover:opacity-90 transition-opacity"
          >
            Open Phone Connect
          </button>
        </div>
      )}

      {/* Alerts */}
      {errorMessage && (
        <div className="rounded-2xl px-4 py-3 bg-[var(--destructive)]/12 border border-[var(--destructive)]/30 text-[13px] text-[var(--destructive)] flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}
      {statusMessage && (
        <div className="rounded-2xl px-4 py-3 bg-[var(--surface-container)] text-[13px] text-[var(--on-surface)] flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Main Workspace Grid: Left = Action Panel, Right = Live Transfer Queue */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 space-y-5">
          {directionTab === 'pc_to_phone' ? (
            <>
              {/* Drag & Drop Zone */}
              <div
                className={`noma-card p-7 transition-all ${
                  isDragHovering
                    ? 'ring-2 ring-[var(--on-surface)] scale-[1.005]'
                    : ''
                }`}
              >
                <div className="flex flex-col items-center text-center py-4 border border-dashed border-[var(--outline-variant)] rounded-2xl px-6">
                  <div className="w-12 h-12 rounded-full bg-[var(--surface-container)] flex items-center justify-center text-[var(--on-surface)] mb-3">
                    <UploadCloud className="w-5 h-5" />
                  </div>
                  <h2 className="text-[16px] font-bold text-[var(--on-surface)]">
                    {isDragHovering
                      ? 'Drop audio files or album folders to send'
                      : 'Drag & drop tracks or album folders here'}
                  </h2>
                  <p className="text-[13px] text-[var(--on-surface-variant)] mt-1 max-w-[440px]">
                    Streams raw FLAC, WAV, ALAC, MP3, AAC, OGG, or OPUS straight into your phone&apos;s
                    MediaStore and refreshes Noma Android automatically.
                  </p>

                  <div className="flex flex-wrap items-center justify-center gap-2.5 mt-5">
                    <button
                      type="button"
                      disabled={!phoneStatus.connected}
                      onClick={handlePickFilesUpload}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold hover:opacity-90 disabled:opacity-40 transition-opacity"
                    >
                      <FileAudio className="w-4 h-4" />
                      <span>Pick Audio Files</span>
                    </button>
                    <button
                      type="button"
                      disabled={!phoneStatus.connected}
                      onClick={handlePickFoldersUpload}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-[var(--surface-container)] text-[var(--on-surface)] text-[13px] font-semibold hover:bg-[var(--surface-high)] disabled:opacity-40 transition-colors"
                    >
                      <FolderInput className="w-4 h-4" />
                      <span>Pick Album Folder</span>
                    </button>
                  </div>
                </div>

                {/* Target Phone Folder & Options */}
                <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                  <div>
                    <label className="block text-[11.5px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)] mb-1.5">
                      Phone Target Directory
                    </label>
                    <input
                      type="text"
                      value={phoneTargetSubDir}
                      onChange={(e) => setPhoneTargetSubDir(e.target.value)}
                      placeholder="Music/Noma"
                      className="w-full px-3.5 py-2 rounded-xl bg-[var(--surface-container)] text-[13px] text-[var(--on-surface)] outline-none border border-transparent focus:border-[var(--outline)]"
                    />
                  </div>
                  <label className="flex items-center gap-2.5 text-[13px] text-[var(--on-surface-variant)] cursor-pointer sm:pt-5">
                    <input
                      type="checkbox"
                      checked={preserveAlbumFolders}
                      onChange={(e) => setPreserveAlbumFolders(e.target.checked)}
                      className="accent-[var(--on-surface)] w-4 h-4"
                    />
                    <span>Preserve Artist / Album subfolders</span>
                  </label>
                </div>
              </div>

              {/* Quick Push from Local PC Library */}
              <div className="noma-card p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-[15.5px] font-bold text-[var(--on-surface)]">
                      Send from PC Library
                    </h3>
                    <p className="text-[12.5px] text-[var(--on-surface-variant)]">
                      {localAlbums.length} local album{localAlbums.length === 1 ? '' : 's'} · {localTracks.length} tracks
                    </p>
                  </div>
                  <div className="relative w-full sm:w-56">
                    <Search className="w-3.5 h-3.5 text-[var(--on-surface-variant)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter local albums..."
                      className="w-full pl-9 pr-3 py-2 rounded-full bg-[var(--surface-container)] text-[12.5px] text-[var(--on-surface)] outline-none"
                    />
                  </div>
                </div>

                {localAlbums.length === 0 ? (
                  <p className="text-[13px] text-[var(--on-surface-variant)] py-6 text-center">
                    No local PC albums found. Add a local folder in Settings or drag files above.
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--outline-variant)]/30 max-h-[360px] overflow-y-auto pr-1">
                    {localAlbums.slice(0, 60).map((album) => {
                      const totalBytes = album.tracks.reduce((sum, t) => sum + t.sizeBytes, 0);
                      return (
                        <div
                          key={`${album.name}-${album.artist}`}
                          className="py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <TrackArtwork
                              artPath={album.artPath}
                              alt={album.name}
                              size={42}
                              rounded="sm"
                            />
                            <div className="min-w-0">
                              <div className="text-[13.5px] font-semibold text-[var(--on-surface)] truncate">
                                {album.name}
                              </div>
                              <div className="text-[12px] text-[var(--on-surface-variant)] truncate">
                                {album.artist} · {album.tracks.length} tracks · {formatBytes(totalBytes)}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={!phoneStatus.connected}
                            onClick={() =>
                              handleSendLocalTracks(
                                album.tracks.map((t) => t.id),
                                album.name,
                              )
                            }
                            className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--on-surface)] hover:text-[var(--on-primary)] text-[12px] font-semibold text-[var(--on-surface)] disabled:opacity-40 transition-colors"
                          >
                            <ArrowUpFromLine className="w-3.5 h-3.5" />
                            <span>Send</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            /* Phone -> PC Downloader */
            <div className="noma-card p-6 space-y-5">
              {/* Destination Picker */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[16px] font-bold text-[var(--on-surface)]">
                      Pull from {phoneStatus.deviceName ?? 'Phone'} to PC
                    </h2>
                    <p className="text-[12.5px] text-[var(--on-surface-variant)]">
                      Save raw lossless copies of tracks, full albums, or playlists locally.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="flex-1 min-w-[220px] px-3.5 py-2.5 rounded-xl bg-[var(--surface-container)] text-[12.5px] text-[var(--on-surface)] truncate">
                    {pcDestDir || 'No PC destination folder selected'}
                  </div>
                  <button
                    type="button"
                    onClick={handlePickPcDest}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[12.5px] font-semibold text-[var(--on-surface)] transition-colors"
                  >
                    <FolderOpen className="w-4 h-4" />
                    <span>Choose Folder</span>
                  </button>
                </div>

                <label className="inline-flex items-center gap-2.5 text-[12.5px] text-[var(--on-surface-variant)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={organizeByAlbum}
                    onChange={(e) => setOrganizeByAlbum(e.target.checked)}
                    className="accent-[var(--on-surface)] w-4 h-4"
                  />
                  <span>Organize downloads into Artist / Album folders</span>
                </label>
              </div>

              {/* Sub-tabs + Search */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--outline-variant)]/30">
                <div className="inline-flex items-center gap-1.5">
                  {(
                    [
                      ['albums', `Albums (${phoneAlbums.length})`],
                      ['playlists', `Playlists (${phonePlaylists.length})`],
                      ['tracks', `Tracks (${phoneTracks.length})`],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setPullTab(id)}
                      className={`px-3.5 py-1.5 rounded-full text-[12.5px] font-semibold transition-colors ${
                        pullTab === id
                          ? 'bg-[var(--on-surface)] text-[var(--on-primary)]'
                          : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-52">
                  <Search className="w-3.5 h-3.5 text-[var(--on-surface-variant)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search phone library..."
                    className="w-full pl-9 pr-3 py-1.5 rounded-full bg-[var(--surface-container)] text-[12.5px] text-[var(--on-surface)] outline-none"
                  />
                </div>
              </div>

              {/* Phone Browse Lists */}
              <div className="divide-y divide-[var(--outline-variant)]/30 max-h-[420px] overflow-y-auto pr-1">
                {pullTab === 'albums' &&
                  (phoneAlbums.length === 0 ? (
                    <p className="text-[13px] text-[var(--on-surface-variant)] py-8 text-center">
                      No phone albums available. Connect and sync your phone first.
                    </p>
                  ) : (
                    phoneAlbums.slice(0, 80).map((album) => {
                      const totalBytes = album.tracks.reduce((sum, t) => sum + t.sizeBytes, 0);
                      return (
                        <div
                          key={`${album.name}-${album.artist}`}
                          className="py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <TrackArtwork
                              artPath={album.artPath}
                              alt={album.name}
                              size={42}
                              rounded="sm"
                            />
                            <div className="min-w-0">
                              <div className="text-[13.5px] font-semibold text-[var(--on-surface)] truncate">
                                {album.name}
                              </div>
                              <div className="text-[12px] text-[var(--on-surface-variant)] truncate">
                                {album.artist} · {album.tracks.length} tracks · {formatBytes(totalBytes)}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={!phoneStatus.connected}
                            onClick={() =>
                              handlePullPhoneTracks(
                                album.tracks.map((t) => t.id),
                                album.name,
                              )
                            }
                            className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--on-surface)] hover:text-[var(--on-primary)] text-[12px] font-semibold text-[var(--on-surface)] disabled:opacity-40 transition-colors"
                          >
                            <ArrowDownToLine className="w-3.5 h-3.5" />
                            <span>Pull Album</span>
                          </button>
                        </div>
                      );
                    })
                  ))}

                {pullTab === 'playlists' &&
                  (filteredPhonePlaylists.length === 0 ? (
                    <p className="text-[13px] text-[var(--on-surface-variant)] py-8 text-center">
                      No phone playlists found.
                    </p>
                  ) : (
                    filteredPhonePlaylists.map((pl) => (
                      <div
                        key={pl.id}
                        className="py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-[42px] h-[42px] rounded-lg bg-[var(--surface-container)] flex items-center justify-center shrink-0">
                            <ListMusic className="w-4 h-4 text-[var(--on-surface-variant)]" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-[13.5px] font-semibold text-[var(--on-surface)] truncate">
                              {pl.name}
                            </div>
                            <div className="text-[12px] text-[var(--on-surface-variant)]">
                              {pl.trackIds.length} tracks
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={!phoneStatus.connected || pl.trackIds.length === 0}
                          onClick={() => handlePullPhoneTracks(pl.trackIds, pl.name)}
                          className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--on-surface)] hover:text-[var(--on-primary)] text-[12px] font-semibold text-[var(--on-surface)] disabled:opacity-40 transition-colors"
                        >
                          <ArrowDownToLine className="w-3.5 h-3.5" />
                          <span>Pull Playlist</span>
                        </button>
                      </div>
                    ))
                  ))}

                {pullTab === 'tracks' &&
                  (filteredPhoneTracks.length === 0 ? (
                    <p className="text-[13px] text-[var(--on-surface-variant)] py-8 text-center">
                      No matching phone tracks found.
                    </p>
                  ) : (
                    filteredPhoneTracks.slice(0, 120).map((t) => (
                      <div
                        key={t.id}
                        className="py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <TrackArtwork artPath={t.artPath} alt={t.album} size={38} rounded="sm" />
                          <div className="min-w-0">
                            <div className="text-[13px] font-semibold text-[var(--on-surface)] truncate">
                              {t.title}
                            </div>
                            <div className="text-[11.5px] text-[var(--on-surface-variant)] truncate">
                              {t.artist} · {t.codec} · {formatBytes(t.sizeBytes)}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={!phoneStatus.connected}
                          onClick={() => handlePullPhoneTracks([t.id], t.title)}
                          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--on-surface)] hover:text-[var(--on-primary)] text-[12px] font-semibold text-[var(--on-surface)] disabled:opacity-40 transition-colors"
                        >
                          <ArrowDownToLine className="w-3.5 h-3.5" />
                          <span>Pull</span>
                        </button>
                      </div>
                    ))
                  ))}
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Live Transfer Queue */}
        <div className="xl:col-span-5 noma-card p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[15.5px] font-bold text-[var(--on-surface)]">
                Transfer Activity
              </h3>
              <p className="text-[12px] text-[var(--on-surface-variant)]">
                {transfers.activeCount} active · {transfers.completedCount} done
                {transfers.failedCount > 0 ? ` · ${transfers.failedCount} failed` : ''}
              </p>
            </div>
            {(transfers.completedCount > 0 || transfers.failedCount > 0) && (
              <button
                type="button"
                onClick={() => nomaApi.clearCompletedTransfers().then(onTransfersChange)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[12px] font-semibold text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            )}
          </div>

          {transfers.jobs.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <div className="w-10 h-10 rounded-full bg-[var(--surface-container)] flex items-center justify-center mx-auto text-[var(--on-surface-variant)]">
                <Disc3 className="w-4 h-4" />
              </div>
              <p className="text-[13px] font-medium text-[var(--on-surface-variant)]">
                No transfers yet
              </p>
              <p className="text-[12px] text-[var(--on-surface-variant)]/80">
                Drop files, push albums to your phone, or pull tracks to your PC.
              </p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
              {transfers.jobs.map((job) => {
                const pct =
                  job.totalBytes > 0
                    ? Math.min(100, Math.round((job.bytesTransferred / job.totalBytes) * 100))
                    : job.status === 'completed'
                      ? 100
                      : 0;
                return (
                  <div
                    key={job.id}
                    className="p-3.5 rounded-2xl bg-[var(--surface-container)]/65 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[var(--surface-high)] text-[var(--on-surface-variant)]">
                            {job.direction === 'pc_to_phone' ? (
                              <>
                                <ArrowUpFromLine className="w-2.5 h-2.5" />
                                PC → Phone
                              </>
                            ) : (
                              <>
                                <ArrowDownToLine className="w-2.5 h-2.5" />
                                Phone → PC
                              </>
                            )}
                          </span>
                          <span className="text-[13px] font-semibold text-[var(--on-surface)] truncate">
                            {job.title}
                          </span>
                        </div>
                        <div className="text-[11.5px] text-[var(--on-surface-variant)] truncate mt-0.5">
                          {job.subtitle}
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-1 text-[11.5px] font-semibold">
                        {job.status === 'transferring' && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--on-surface)]" />
                        )}
                        {job.status === 'completed' && (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                        )}
                        {job.status === 'failed' && (
                          <AlertCircle className="w-3.5 h-3.5 text-[var(--destructive)]" />
                        )}
                        <span className="tabular-nums text-[var(--on-surface-variant)]">
                          {job.status === 'queued'
                            ? 'Queued'
                            : job.status === 'failed'
                              ? 'Failed'
                              : `${pct}%`}
                        </span>
                      </div>
                    </div>

                    {/* Progress bar */}
                    <div className="h-1.5 rounded-full bg-[var(--surface-high)] overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-150 ${
                          job.status === 'failed'
                            ? 'bg-[var(--destructive)]'
                            : 'bg-[var(--on-surface)]'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-[var(--on-surface-variant)] tabular-nums">
                      <span className="truncate max-w-[65%]" title={job.destination}>
                        {job.error ? job.error : job.destination}
                      </span>
                      <span>
                        {formatBytes(job.bytesTransferred)} / {formatBytes(job.totalBytes)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
