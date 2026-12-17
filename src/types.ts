export type TrackSource = 'local' | 'phone';
export type SourceFilter = 'all' | 'local' | 'phone';
export type RepeatMode = 'off' | 'all' | 'one';
export type ThemeMode = 'light' | 'dark' | 'amoled';

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumArtist?: string | null;
  genre?: string | null;
  year?: number | null;
  trackNumber?: number | null;
  durationMs: number;
  codec: string;
  bitrateKbps?: number | null;
  sampleRateHz?: number | null;
  bitDepth?: number | null;
  sizeBytes: number;
  filePath: string;
  artPath?: string | null;
  source: TrackSource;
  phoneSongId?: number | null;
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
  source: TrackSource;
  artPath?: string | null;
}

export interface DiscoveredPhone {
  deviceName: string;
  host: string;
  port: number;
  baseUrl: string;
  connectionKind: 'usb' | 'wifi' | string;
  nomaVersion: string;
  protocolVersion: number;
}

export interface PhoneConnectionStatus {
  connected: boolean;
  paired: boolean;
  deviceName?: string | null;
  baseUrl?: string | null;
  connectionKind?: 'usb' | 'wifi' | string | null;
  trackCount: number;
  playlistCount: number;
  ramCachedTracks: number;
  ramCachedBytes: number;
  lastError?: string | null;
}

export type TransferDirection = 'pc_to_phone' | 'phone_to_pc';
export type TransferStatus = 'queued' | 'transferring' | 'completed' | 'failed';

export interface TransferJob {
  id: string;
  direction: TransferDirection;
  title: string;
  subtitle: string;
  fileName: string;
  destination: string;
  bytesTransferred: number;
  totalBytes: number;
  status: TransferStatus;
  error?: string | null;
}

export interface TransferSnapshot {
  jobs: TransferJob[];
  activeCount: number;
  completedCount: number;
  failedCount: number;
}

export interface LyricsLine {
  timeMs: number;
  text: string;
}

export interface LyricsPayload {
  trackId: string;
  source: 'embedded' | 'lrclib' | 'none' | string;
  synced: boolean;
  instrumental: boolean;
  lines: LyricsLine[];
  plain?: string | null;
}

export interface MetadataCandidate {
  provider: 'Apple Music' | 'Deezer' | 'MusicBrainz' | 'TheAudioDB' | 'LRCLIB' | string;
  title: string;
  artist: string;
  album: string;
  albumArtist?: string | null;
  genre?: string | null;
  year?: number | null;
  trackNumber?: number | null;
  coverUrl?: string | null;
  lyrics?: string | null;
}

export interface TrackTagUpdate {
  trackId: string;
  title: string;
  artist: string;
  album: string;
  albumArtist?: string | null;
  genre?: string | null;
  year?: number | null;
  trackNumber?: number | null;
  lyrics?: string | null;
  coverUrl?: string | null;
  coverFilePath?: string | null;
}

export interface PlayerStateSnapshot {
  currentTrack: Track | null;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  queue: Track[];
  queueIndex: number | null;
  waveform: number[];
  liveLevel: number;
  bufferProgress: number;
  outputDevice: string;
  availableOutputs: string[];
}

export interface LibrarySnapshot {
  tracks: Track[];
  playlists: Playlist[];
  favoriteIds: string[];
  recentlyPlayedIds: string[];
  musicDirs: string[];
  isScanning: boolean;
}

export interface AppConfig {
  theme: ThemeMode;
  userName: string;
  musicDirs: string[];
  playlists: Playlist[];
  favoriteIds: string[];
  recentlyPlayedIds: string[];
  volume: number;
  minimizeToTray?: boolean;
}

export type MainTab =
  | 'home'
  | 'library'
  | 'queue'
  | 'phone'
  | 'transfer'
  | 'metadata'
  | 'settings';

export type LibrarySubTab = 'playlists' | 'albums' | 'artists' | 'genres' | 'tracks';

export type DetailTarget =
  | { kind: 'album'; name: string }
  | { kind: 'artist'; name: string }
  | { kind: 'genre'; name: string }
  | { kind: 'playlist'; id: string }
  | { kind: 'favorites' };

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatTotalDuration(ms: number): string {
  const totalMins = Math.round(ms / 60000);
  if (totalMins < 60) return `${totalMins} min`;
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  return m > 0 ? `${h} hr ${m} min` : `${h} hr`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatAudioSpec(track: Track): string {
  const parts: string[] = [track.codec || 'AUDIO'];
  if (track.bitDepth && track.sampleRateHz) {
    const khz = (track.sampleRateHz / 1000).toFixed(track.sampleRateHz % 1000 === 0 ? 0 : 1);
    parts.push(`${track.bitDepth}-bit / ${khz} kHz`);
  } else if (track.sampleRateHz) {
    const khz = (track.sampleRateHz / 1000).toFixed(track.sampleRateHz % 1000 === 0 ? 0 : 1);
    parts.push(`${khz} kHz`);
  }
  if (track.bitrateKbps) {
    parts.push(`${track.bitrateKbps} kbps`);
  }
  if (track.source === 'phone') {
    parts.push('Phone Stream');
  }
  return parts.join(' · ');
}

export function getGreeting(userName: string): string {
  const hour = new Date().getHours();
  const prefix =
    hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const clean = userName.trim();
  return clean ? `${prefix}, ${clean}` : prefix;
}

export function generateDeterministicWaveform(seedKey: string, bars = 52): number[] {
  let h = 2166136261;
  for (let i = 0; i < seedKey.length; i++) {
    h ^= seedKey.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const next = () => {
    h += 0x6d2b79f5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const phase1 = next() * Math.PI * 2;
  const phase2 = next() * Math.PI * 2;
  const phase3 = next() * Math.PI * 2;
  const freq1 = 2.5 + next() * 2.0;
  const freq2 = 5.0 + next() * 3.0;
  const out: number[] = [];
  for (let i = 0; i < bars; i++) {
    const t = bars > 1 ? i / (bars - 1) : 0.5;
    const intro = t < 0.08 ? (t / 0.08) * 0.7 + 0.3 : 1.0;
    const outro = t > 0.92 ? ((1 - t) / 0.08) * 0.7 + 0.3 : 1.0;
    const macro =
      Math.sin(t * Math.PI * freq1 + phase1) * 0.5 +
      Math.cos(t * Math.PI * freq2 + phase2) * 0.3 +
      Math.sin(t * Math.PI * 11 + phase3) * 0.2;
    const norm = (macro + 1) * 0.5;
    const jitter = 0.55 + next() * 0.45;
    const spike = next() > 0.85 ? 0.22 : 0;
    out.push(Math.min(1, Math.max(0.14, (0.35 + 0.55 * norm) * jitter + spike)) * intro * outro);
  }
  return out;
}
