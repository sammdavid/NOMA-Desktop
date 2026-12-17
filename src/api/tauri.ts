import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  AppConfig,
  DiscoveredPhone,
  LibrarySnapshot,
  LyricsPayload,
  MetadataCandidate,
  PhoneConnectionStatus,
  PlayerStateSnapshot,
  ThemeMode,
  TrackTagUpdate,
  TransferSnapshot,
} from '../types';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function resolveArtworkUrl(artPath?: string | null): string | null {
  if (!artPath) return null;
  if (
    artPath.startsWith('http://') ||
    artPath.startsWith('https://') ||
    artPath.startsWith('data:')
  ) {
    return artPath;
  }
  if (!isTauriRuntime()) return null;
  try {
    return convertFileSrc(artPath);
  } catch {
    return null;
  }
}

export const DEFAULT_LIBRARY: LibrarySnapshot = {
  tracks: [],
  playlists: [],
  favoriteIds: [],
  recentlyPlayedIds: [],
  musicDirs: [],
  isScanning: false,
};

export const DEFAULT_PLAYER: PlayerStateSnapshot = {
  currentTrack: null,
  isPlaying: false,
  positionMs: 0,
  durationMs: 0,
  volume: 0.85,
  shuffle: false,
  repeatMode: 'off',
  queue: [],
  queueIndex: null,
  waveform: [],
  liveLevel: 0,
  bufferProgress: 0,
  outputDevice: 'System Default',
  availableOutputs: ['System Default'],
};

export const DEFAULT_CONFIG: AppConfig = {
  theme: 'dark',
  userName: '',
  musicDirs: [],
  playlists: [],
  favoriteIds: [],
  recentlyPlayedIds: [],
  volume: 0.85,
  minimizeToTray: true,
};

export const DEFAULT_PHONE_STATUS: PhoneConnectionStatus = {
  connected: false,
  paired: false,
  deviceName: null,
  baseUrl: null,
  connectionKind: null,
  trackCount: 0,
  playlistCount: 0,
  ramCachedTracks: 0,
  ramCachedBytes: 0,
  lastError: null,
};

export const DEFAULT_TRANSFERS: TransferSnapshot = {
  jobs: [],
  activeCount: 0,
  completedCount: 0,
  failedCount: 0,
};

export const nomaApi = {
  async getLibrary(): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('get_library');
  },

  async getPlayerState(): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('get_player_state');
  },

  async getAppConfig(): Promise<AppConfig> {
    if (!isTauriRuntime()) return DEFAULT_CONFIG;
    return invoke<AppConfig>('get_app_config');
  },

  async setTheme(theme: ThemeMode): Promise<AppConfig> {
    if (!isTauriRuntime()) return { ...DEFAULT_CONFIG, theme };
    return invoke<AppConfig>('set_theme', { theme });
  },

  async setUserName(name: string): Promise<AppConfig> {
    if (!isTauriRuntime()) return { ...DEFAULT_CONFIG, userName: name };
    return invoke<AppConfig>('set_user_name', { name });
  },

  async setMinimizeToTray(enabled: boolean): Promise<AppConfig> {
    if (!isTauriRuntime()) return { ...DEFAULT_CONFIG, minimizeToTray: enabled };
    return invoke<AppConfig>('set_minimize_to_tray', { enabled });
  },

  async pickMusicDirectory(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const selected = await open({
      directory: true,
      multiple: false,
      title: 'Select Music Folder',
    });
    return typeof selected === 'string' ? selected : null;
  },

  async pickAudioFiles(): Promise<string[]> {
    if (!isTauriRuntime()) return [];
    const selected = await open({
      directory: false,
      multiple: true,
      title: 'Select Audio Files to Send to Phone',
      filters: [
        {
          name: 'Audio Files',
          extensions: ['flac', 'wav', 'aif', 'aiff', 'alac', 'm4a', 'mp3', 'aac', 'ogg', 'opus'],
        },
      ],
    });
    if (Array.isArray(selected)) return selected;
    return typeof selected === 'string' ? [selected] : [];
  },

  async pickFoldersForUpload(): Promise<string[]> {
    if (!isTauriRuntime()) return [];
    const selected = await open({
      directory: true,
      multiple: true,
      title: 'Select Album Folders to Send to Phone',
    });
    if (Array.isArray(selected)) return selected;
    return typeof selected === 'string' ? [selected] : [];
  },

  async pickImageFile(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const selected = await open({
      directory: false,
      multiple: false,
      title: 'Select Cover Art Image',
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    });
    return typeof selected === 'string' ? selected : null;
  },

  async addMusicDir(path: string): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('add_music_dir', { path });
  },

  async removeMusicDir(path: string): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('remove_music_dir', { path });
  },

  async rescanLibrary(): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('rescan_library');
  },

  // ── Phone Companion API ────────────────────────────────────────────────────

  async discoverPhones(): Promise<DiscoveredPhone[]> {
    if (!isTauriRuntime()) return [];
    return invoke<DiscoveredPhone[]>('discover_phones');
  },

  async getPhoneStatus(): Promise<PhoneConnectionStatus> {
    if (!isTauriRuntime()) return DEFAULT_PHONE_STATUS;
    return invoke<PhoneConnectionStatus>('get_phone_status');
  },

  async pairPhone(
    baseUrl: string,
    pin: string,
    clientName?: string,
  ): Promise<PhoneConnectionStatus> {
    if (!isTauriRuntime()) return DEFAULT_PHONE_STATUS;
    return invoke<PhoneConnectionStatus>('pair_phone', {
      baseUrl,
      pin,
      clientName: clientName ?? null,
    });
  },

  async syncPhoneLibrary(): Promise<PhoneConnectionStatus> {
    if (!isTauriRuntime()) return DEFAULT_PHONE_STATUS;
    return invoke<PhoneConnectionStatus>('sync_phone_library');
  },

  async disconnectPhone(): Promise<PhoneConnectionStatus> {
    if (!isTauriRuntime()) return DEFAULT_PHONE_STATUS;
    return invoke<PhoneConnectionStatus>('disconnect_phone');
  },

  // ── Phase 4: 2-Way Wireless Music Transfer API ────────────────────────────

  async getTransfers(): Promise<TransferSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_TRANSFERS;
    return invoke<TransferSnapshot>('get_transfers');
  },

  async clearCompletedTransfers(): Promise<TransferSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_TRANSFERS;
    return invoke<TransferSnapshot>('clear_completed_transfers');
  },

  async uploadPathsToPhone(paths: string[], relativeDir?: string): Promise<TransferSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_TRANSFERS;
    return invoke<TransferSnapshot>('upload_paths_to_phone', {
      paths,
      relativeDir: relativeDir ?? null,
    });
  },

  async uploadTracksToPhone(
    trackIds: string[],
    relativeDir?: string,
    preserveAlbumFolders = true,
  ): Promise<TransferSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_TRANSFERS;
    return invoke<TransferSnapshot>('upload_tracks_to_phone', {
      trackIds,
      relativeDir: relativeDir ?? null,
      preserveAlbumFolders,
    });
  },

  async downloadPhoneTracks(
    trackIds: string[],
    destDir: string,
    organizeByAlbum = true,
  ): Promise<TransferSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_TRANSFERS;
    return invoke<TransferSnapshot>('download_phone_tracks', {
      trackIds,
      destDir,
      organizeByAlbum,
    });
  },

  // ── Phase 4: Synced Lyrics API ─────────────────────────────────────────────

  async getTrackLyrics(trackId: string): Promise<LyricsPayload> {
    if (!isTauriRuntime()) {
      return {
        trackId,
        source: 'none',
        synced: false,
        instrumental: false,
        lines: [],
        plain: null,
      };
    }
    return invoke<LyricsPayload>('get_track_lyrics', { trackId });
  },

  // ── Phase 4: Metadata Utility (5 Keyless Providers + Lofty Writer) ────────

  async searchMetadataProviders(
    title: string,
    artist: string,
    album?: string,
  ): Promise<MetadataCandidate[]> {
    if (!isTauriRuntime()) return [];
    return invoke<MetadataCandidate[]>('search_metadata_providers', {
      title,
      artist,
      album: album ?? null,
    });
  },

  async readTrackEmbeddedLyrics(trackId: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>('read_track_embedded_lyrics', { trackId });
  },

  async saveTrackTags(update: TrackTagUpdate): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('save_track_tags', { update });
  },

  // ── Playback & Queue API ───────────────────────────────────────────────────

  async playTrack(trackId: string): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('play_track', { trackId });
  },

  async playQueue(
    trackIds: string[],
    startIndex = 0,
    shuffleNow?: boolean,
  ): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('play_queue', {
      trackIds,
      startIndex,
      shuffleNow: shuffleNow ?? null,
    });
  },

  async togglePlayPause(): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('toggle_play_pause');
  },

  async nextTrack(): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('next_track');
  },

  async prevTrack(): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('prev_track');
  },

  async seekTo(positionMs: number): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('seek_to', {
      positionMs: Math.max(0, Math.round(positionMs)),
    });
  },

  async setVolume(volume: number): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('set_volume', { volume });
  },

  async toggleShuffle(): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('toggle_shuffle');
  },

  async cycleRepeatMode(): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('cycle_repeat_mode');
  },

  async setOutputDevice(deviceName: string | null): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('set_output_device', { deviceName });
  },

  async enqueueNext(trackId: string): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('enqueue_next', { trackId });
  },

  async enqueueEnd(trackId: string): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('enqueue_end', { trackId });
  },

  async jumpToQueueIndex(index: number): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('jump_to_queue_index', { index });
  },

  async removeFromQueue(index: number): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('remove_from_queue', { index });
  },

  async reorderQueue(fromIndex: number, toIndex: number): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('reorder_queue', { fromIndex, toIndex });
  },

  async clearQueue(): Promise<PlayerStateSnapshot> {
    if (!isTauriRuntime()) return DEFAULT_PLAYER;
    return invoke<PlayerStateSnapshot>('clear_queue');
  },

  async toggleFavorite(trackId: string): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('toggle_favorite', { trackId });
  },

  async createPlaylist(name: string, initialTrackIds?: string[]): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('create_playlist', {
      name,
      initialTrackIds: initialTrackIds ?? null,
    });
  },

  async deletePlaylist(playlistId: string): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('delete_playlist', { playlistId });
  },

  async renamePlaylist(playlistId: string, newName: string): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('rename_playlist', { playlistId, newName });
  },

  async addTrackToPlaylist(playlistId: string, trackId: string): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('add_track_to_playlist', { playlistId, trackId });
  },

  async removeTrackFromPlaylist(playlistId: string, trackId: string): Promise<LibrarySnapshot> {
    if (!isTauriRuntime()) return DEFAULT_LIBRARY;
    return invoke<LibrarySnapshot>('remove_track_from_playlist', { playlistId, trackId });
  },

  async listenPlayerState(cb: (state: PlayerStateSnapshot) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<PlayerStateSnapshot>('player:state', (e) => cb(e.payload));
  },

  async listenLibraryUpdated(cb: (lib: LibrarySnapshot) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<LibrarySnapshot>('library:updated', (e) => cb(e.payload));
  },

  async listenPhoneStatus(cb: (st: PhoneConnectionStatus) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<PhoneConnectionStatus>('phone:status', (e) => cb(e.payload));
  },

  async listenTransfersUpdated(cb: (snap: TransferSnapshot) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<TransferSnapshot>('transfer:updated', (e) => cb(e.payload));
  },
};
