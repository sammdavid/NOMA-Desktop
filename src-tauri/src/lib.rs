mod audio;
mod library;
mod lyrics;
mod media_controls;
mod metadata;
mod models;
mod phone;
mod transfer;

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rand::seq::SliceRandom;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

use crate::audio::{
    extract_waveform_peaks, extract_waveform_peaks_from_source, AudioCommand, AudioEngine,
};
use crate::library::{generate_fallback_waveform, load_config, save_config, scan_directories};
use crate::lyrics::{fetch_lyrics_for_track, read_embedded_lyrics, LyricsPayload};
use crate::media_controls::{SystemMediaAction, SystemMediaBridge};
use crate::metadata::{search_all_providers, write_track_tags, MetadataCandidate, TrackTagUpdate};
use crate::models::{
    AppConfig, LibrarySnapshot, PlayerStateSnapshot, Playlist, RepeatMode, Track, TrackSource,
};
use crate::phone::{
    discover_companion_phones, fetch_companion_info, fetch_companion_library, pair_with_companion,
    poll_remote_command, post_remote_state, DiscoveredPhone, PairedPhoneConfig,
    PhoneConnectionStatus, RamBufferPool, RamStreamMediaSource, RemoteCommandWire,
};
use crate::transfer::{
    collect_upload_items_from_paths, collect_upload_items_from_tracks,
    download_phone_track_streaming, upload_file_streaming, TransferDirection, TransferJob,
    TransferManager, TransferSnapshot, TransferStatus, UploadItem,
};

const WAVEFORM_BARS: usize = 52;

struct CoreState {
    config: AppConfig,
    local_tracks: Vec<Track>,
    phone_tracks: Vec<Track>,
    phone_playlists: Vec<Playlist>,
    phone_favorite_ids: Vec<String>,
    phone_connected: bool,
    phone_error: Option<String>,
    is_scanning: bool,
    queue: Vec<Track>,
    original_queue: Vec<Track>,
    queue_index: Option<usize>,
    shuffle: bool,
    repeat_mode: RepeatMode,
    waveform: Vec<f32>,
    active_session_id: u64,
    prebuffered_next_id: Option<String>,
    remote_controlling: bool,
}

impl CoreState {
    fn merged_tracks(&self) -> Vec<Track> {
        let mut out = Vec::with_capacity(self.local_tracks.len() + self.phone_tracks.len());
        out.extend(self.local_tracks.iter().cloned());
        out.extend(self.phone_tracks.iter().cloned());
        out
    }

    fn find_track(&self, track_id: &str) -> Option<Track> {
        self.local_tracks
            .iter()
            .find(|t| t.id == track_id)
            .or_else(|| self.phone_tracks.iter().find(|t| t.id == track_id))
            .cloned()
    }

    fn merged_playlists(&self) -> Vec<Playlist> {
        let mut out = Vec::with_capacity(self.config.playlists.len() + self.phone_playlists.len());
        out.extend(self.config.playlists.iter().cloned());
        out.extend(self.phone_playlists.iter().cloned());
        out
    }

    fn merged_favorites(&self) -> Vec<String> {
        let mut out = self.config.favorite_ids.clone();
        for id in &self.phone_favorite_ids {
            if !out.contains(id) {
                out.push(id.clone());
            }
        }
        out
    }
}

pub struct AppState {
    core: Arc<Mutex<CoreState>>,
    audio: Arc<AudioEngine>,
    ram_pool: Arc<RamBufferPool>,
    transfers: Arc<TransferManager>,
    media_controls: Arc<SystemMediaBridge>,
    session_counter: Arc<AtomicU64>,
    config_path: PathBuf,
    art_cache_dir: PathBuf,
    app_handle: AppHandle,
}

fn codec_to_ext_hint(codec: &str) -> Option<String> {
    let lower = codec.to_ascii_lowercase();
    if lower.contains("flac") {
        Some("flac".to_string())
    } else if lower.contains("wav") {
        Some("wav".to_string())
    } else if lower.contains("mp3") || lower.contains("mpeg") {
        Some("mp3".to_string())
    } else if lower.contains("alac") || lower.contains("aac") || lower.contains("m4a") {
        Some("m4a".to_string())
    } else if lower.contains("opus") {
        Some("opus".to_string())
    } else if lower.contains("ogg") || lower.contains("vorbis") {
        Some("ogg".to_string())
    } else if lower.contains("aif") {
        Some("aiff".to_string())
    } else {
        None
    }
}

impl AppState {
    fn snapshot_library(&self) -> LibrarySnapshot {
        let g = self.core.lock().unwrap();
        LibrarySnapshot {
            tracks: g.merged_tracks(),
            playlists: g.merged_playlists(),
            favorite_ids: g.merged_favorites(),
            recently_played_ids: g.config.recently_played_ids.clone(),
            music_dirs: g.config.music_dirs.clone(),
            is_scanning: g.is_scanning,
        }
    }

    fn snapshot_player(&self) -> PlayerStateSnapshot {
        let g = self.core.lock().unwrap();
        let current_track = g.queue_index.and_then(|idx| g.queue.get(idx)).cloned();
        let engine_dur = self.audio.telemetry.duration_ms.load(Ordering::Relaxed);
        let duration_ms = if engine_dur > 0 {
            engine_dur
        } else {
            current_track.as_ref().map(|t| t.duration_ms).unwrap_or(0)
        };

        let buffer_progress = match &current_track {
            Some(t) if t.source == TrackSource::Phone => self
                .ram_pool
                .get(&t.id)
                .map(|b| b.progress_fraction())
                .unwrap_or(0.0),
            Some(_) => 1.0,
            None => 0.0,
        };

        PlayerStateSnapshot {
            current_track,
            is_playing: self.audio.telemetry.is_playing.load(Ordering::Relaxed),
            position_ms: self.audio.telemetry.position_ms.load(Ordering::Relaxed),
            duration_ms,
            volume: self.audio.telemetry.volume(),
            shuffle: g.shuffle,
            repeat_mode: g.repeat_mode,
            queue: g.queue.clone(),
            queue_index: g.queue_index,
            waveform: g.waveform.clone(),
            live_level: self.audio.telemetry.live_level(),
            buffer_progress,
            output_device: self.audio.telemetry.output_name(),
            available_outputs: AudioEngine::list_output_devices(),
        }
    }

    fn snapshot_phone_status(&self) -> PhoneConnectionStatus {
        let g = self.core.lock().unwrap();
        let (ram_cached_tracks, ram_cached_bytes) = self.ram_pool.stats();
        PhoneConnectionStatus {
            connected: g.phone_connected,
            paired: g.config.paired_phone.is_some(),
            device_name: g.config.paired_phone.as_ref().map(|p| p.device_name.clone()),
            base_url: g.config.paired_phone.as_ref().map(|p| p.base_url.clone()),
            connection_kind: g
                .config
                .paired_phone
                .as_ref()
                .map(|p| p.connection_kind.clone()),
            track_count: g.phone_tracks.len(),
            playlist_count: g.phone_playlists.len(),
            ram_cached_tracks,
            ram_cached_bytes,
            last_error: g.phone_error.clone(),
        }
    }

    fn emit_player(&self) {
        let snap = self.snapshot_player();
        self.media_controls.update_state(
            snap.current_track.as_ref(),
            snap.is_playing,
            snap.position_ms,
        );
        let _ = self.app_handle.emit("player:state", &snap);
    }

    fn handle_system_media_action(self: &Arc<Self>, action: SystemMediaAction) {
        match action {
            SystemMediaAction::Play => {
                if !self.audio.telemetry.is_playing.load(Ordering::Relaxed) {
                    let has_track = self.core.lock().unwrap().queue_index.is_some();
                    if has_track {
                        self.audio.send(AudioCommand::Resume);
                        self.audio.telemetry.is_playing.store(true, Ordering::Relaxed);
                        self.emit_player();
                    }
                }
            }
            SystemMediaAction::Pause => {
                if self.audio.telemetry.is_playing.load(Ordering::Relaxed) {
                    self.audio.send(AudioCommand::Pause);
                    self.audio.telemetry.is_playing.store(false, Ordering::Relaxed);
                    self.emit_player();
                }
            }
            SystemMediaAction::Toggle => {
                let is_playing = self.audio.telemetry.is_playing.load(Ordering::Relaxed);
                if is_playing {
                    self.audio.send(AudioCommand::Pause);
                    self.audio.telemetry.is_playing.store(false, Ordering::Relaxed);
                } else {
                    let has_track = self.core.lock().unwrap().queue_index.is_some();
                    if has_track {
                        self.audio.send(AudioCommand::Resume);
                        self.audio.telemetry.is_playing.store(true, Ordering::Relaxed);
                    }
                }
                self.emit_player();
            }
            SystemMediaAction::Next => {
                let next_idx = {
                    let g = self.core.lock().unwrap();
                    match (g.queue_index, g.queue.len()) {
                        (Some(i), len) if len > 0 => {
                            if i + 1 < len {
                                Some(i + 1)
                            } else if g.repeat_mode == RepeatMode::All {
                                Some(0)
                            } else {
                                None
                            }
                        }
                        _ => None,
                    }
                };
                if let Some(idx) = next_idx {
                    self.start_playing_index(idx);
                }
            }
            SystemMediaAction::Previous => {
                let pos = self.audio.telemetry.position_ms.load(Ordering::Relaxed);
                if pos > 3000 {
                    self.audio.send(AudioCommand::Seek(0));
                    self.audio.telemetry.position_ms.store(0, Ordering::Relaxed);
                    self.emit_player();
                } else {
                    let prev_idx = {
                        let g = self.core.lock().unwrap();
                        match (g.queue_index, g.queue.len()) {
                            (Some(i), len) if len > 0 => {
                                if i > 0 {
                                    Some(i - 1)
                                } else if g.repeat_mode == RepeatMode::All {
                                    Some(len - 1)
                                } else {
                                    Some(0)
                                }
                            }
                            _ => None,
                        }
                    };
                    if let Some(idx) = prev_idx {
                        self.start_playing_index(idx);
                    }
                }
            }
            SystemMediaAction::Stop => {
                self.audio.send(AudioCommand::Stop);
                self.audio.telemetry.is_playing.store(false, Ordering::Relaxed);
                self.emit_player();
            }
            SystemMediaAction::SeekMs(ms) => {
                self.audio.send(AudioCommand::Seek(ms));
                self.audio.telemetry.position_ms.store(ms, Ordering::Relaxed);
                self.emit_player();
            }
        }
    }

    fn push_remote_state_async(&self) {
        let (paired_opt, remote_active, song_id, shuffle, repeat_str) = {
            let g = self.core.lock().unwrap();
            if !g.remote_controlling || !g.phone_connected {
                return;
            }
            let current_song_id = g
                .queue_index
                .and_then(|i| g.queue.get(i))
                .and_then(|t| t.phone_song_id);
            let rep = match g.repeat_mode {
                RepeatMode::All => "all",
                RepeatMode::One => "one",
                RepeatMode::Off => "off",
            };
            (
                g.config.paired_phone.clone(),
                g.remote_controlling,
                current_song_id,
                g.shuffle,
                rep.to_string(),
            )
        };

        let Some(paired) = paired_opt else {
            return;
        };
        let is_playing = self.audio.telemetry.is_playing.load(Ordering::Relaxed);
        let pos_ms = self.audio.telemetry.position_ms.load(Ordering::Relaxed);
        let dur_ms = self.audio.telemetry.duration_ms.load(Ordering::Relaxed);

        std::thread::spawn(move || {
            let _ = post_remote_state(
                &paired,
                remote_active,
                song_id,
                is_playing,
                pos_ms,
                dur_ms,
                shuffle,
                &repeat_str,
            );
        });
    }

    fn emit_library(&self) {
        let _ = self.app_handle.emit("library:updated", self.snapshot_library());
    }

    fn emit_phone_status(&self) {
        let _ = self
            .app_handle
            .emit("phone:status", self.snapshot_phone_status());
    }

    fn emit_transfers(&self) {
        let _ = self
            .app_handle
            .emit("transfer:updated", self.transfers.snapshot());
    }

    fn enqueue_uploads(self: &Arc<Self>, paired: PairedPhoneConfig, items: Vec<UploadItem>) {
        if items.is_empty() {
            return;
        }
        let mut scheduled: Vec<(String, UploadItem)> = Vec::with_capacity(items.len());
        for item in items {
            let id = self.transfers.next_id();
            self.transfers.add_job(TransferJob {
                id: id.clone(),
                direction: TransferDirection::PcToPhone,
                title: item.title.clone(),
                subtitle: item.subtitle.clone(),
                file_name: item.file_name.clone(),
                destination: item.relative_dir.clone(),
                bytes_transferred: 0,
                total_bytes: item.total_bytes,
                status: TransferStatus::Queued,
                error: None,
            });
            scheduled.push((id, item));
        }
        self.emit_transfers();

        let state_clone = Arc::clone(self);
        std::thread::spawn(move || {
            let mut any_succeeded = false;
            for (job_id, item) in scheduled {
                state_clone.transfers.update_job(&job_id, |j| {
                    j.status = TransferStatus::Transferring;
                });
                state_clone.emit_transfers();

                let progress_state = Arc::clone(&state_clone);
                let progress_id = job_id.clone();
                let res = upload_file_streaming(&paired, &item, move |sent, total| {
                    progress_state.transfers.update_job(&progress_id, |j| {
                        j.bytes_transferred = sent;
                        j.total_bytes = total;
                    });
                    progress_state.emit_transfers();
                });

                match res {
                    Ok(()) => {
                        any_succeeded = true;
                        state_clone.transfers.update_job(&job_id, |j| {
                            j.status = TransferStatus::Completed;
                            j.bytes_transferred = j.total_bytes;
                            j.error = None;
                        });
                    }
                    Err(err) => {
                        state_clone.transfers.update_job(&job_id, |j| {
                            j.status = TransferStatus::Failed;
                            j.error = Some(err);
                        });
                    }
                }
                state_clone.emit_transfers();
            }

            // Give Android MediaStore a brief moment to index the uploaded tracks, then sync phone library
            if any_succeeded {
                std::thread::sleep(Duration::from_millis(900));
                let _ = state_clone.refresh_phone_library_blocking(&paired);
            }
        });
    }

    fn start_playing_index(self: &Arc<Self>, index: usize) {
        self.start_playing_index_at(index, 0);
    }

    fn start_playing_index_at(self: &Arc<Self>, index: usize, start_ms: u64) {
        let (track, session_id, paired_opt) = {
            let mut g = self.core.lock().unwrap();
            let Some(track) = g.queue.get(index).cloned() else {
                return;
            };
            g.queue_index = Some(index);
            let session_id = self.session_counter.fetch_add(1, Ordering::SeqCst) + 1;
            g.active_session_id = session_id;
            g.prebuffered_next_id = None;
            g.waveform = generate_fallback_waveform(&track.id, track.duration_ms, WAVEFORM_BARS);

            // Record in recently played (most recent first, max 24)
            g.config.recently_played_ids.retain(|id| id != &track.id);
            g.config.recently_played_ids.insert(0, track.id.clone());
            g.config.recently_played_ids.truncate(24);
            save_config(&self.config_path, &g.config);

            (track, session_id, g.config.paired_phone.clone())
        };

        self.audio
            .telemetry
            .duration_ms
            .store(track.duration_ms, Ordering::Relaxed);
        self.audio
            .telemetry
            .position_ms
            .store(start_ms, Ordering::Relaxed);

        if track.source == TrackSource::Phone {
            // Stop previous track immediately while the new RAM stream primes (~30-80ms)
            self.audio.send(AudioCommand::Stop);
            self.emit_player();
            self.emit_library();

            let Some(song_id) = track.phone_song_id else {
                return;
            };
            let Some(paired) = paired_opt else {
                return;
            };

            let state_clone = Arc::clone(self);
            let ext_hint = codec_to_ext_hint(&track.codec);
            let track_id = track.id.clone();
            let track_dur = track.duration_ms;

            std::thread::spawn(move || {
                let buf = match state_clone.ram_pool.get_or_start(
                    &track_id,
                    song_id,
                    &paired.base_url,
                    &paired.token,
                ) {
                    Ok(b) => b,
                    Err(err) => {
                        if let Ok(mut g) = state_clone.core.lock() {
                            g.phone_error = Some(err);
                        }
                        state_clone.emit_phone_status();
                        return;
                    }
                };

                if let Err(err) = buf.wait_for_initial_prime() {
                    if let Ok(mut g) = state_clone.core.lock() {
                        g.phone_error = Some(err);
                    }
                    state_clone.emit_phone_status();
                    return;
                }

                // Abort if user already skipped to another track during initial prime
                if state_clone.core.lock().unwrap().active_session_id != session_id {
                    return;
                }

                state_clone
                    .audio
                    .telemetry
                    .duration_ms
                    .store(track_dur, Ordering::Relaxed);
                state_clone.audio.send(AudioCommand::PlayMediaSource {
                    source: Box::new(RamStreamMediaSource::new(Arc::clone(&buf))),
                    ext_hint: ext_hint.clone(),
                    session_id,
                    start_ms,
                });
                state_clone.emit_player();
                state_clone.emit_phone_status();
                state_clone.push_remote_state_async();

                // Wait for full-track RAM cache completion, then decode real 52-bar waveform + prebuffer next track!
                while !buf.is_completed() {
                    if state_clone.core.lock().unwrap().active_session_id != session_id {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(120));
                }

                state_clone.emit_player();
                state_clone.emit_phone_status();

                // Pre-buffer next phone track in queue for 0ms gapless transition!
                state_clone.maybe_prebuffer_next_track(session_id);

                // Extract real 52-bar waveform peaks straight from PC RAM (zero extra network traffic!)
                let wave_source = Box::new(RamStreamMediaSource::new(Arc::clone(&buf)));
                if let Some(real_peaks) =
                    extract_waveform_peaks_from_source(wave_source, ext_hint.as_deref(), WAVEFORM_BARS)
                {
                    let mut should_emit = false;
                    if let Ok(mut g) = state_clone.core.lock() {
                        if g.active_session_id == session_id {
                            g.waveform = real_peaks;
                            should_emit = true;
                        }
                    }
                    if should_emit {
                        state_clone.emit_player();
                    }
                }
            });
            return;
        }

        // Local file playback
        self.audio.send(AudioCommand::PlayFile {
            path: PathBuf::from(&track.file_path),
            session_id,
            start_ms,
        });

        self.emit_player();
        self.emit_library();

        // If the next track in queue happens to be a Phone track, pre-buffer it into RAM too!
        self.maybe_prebuffer_next_track(session_id);

        let state_clone = Arc::clone(self);
        let path_clone = PathBuf::from(&track.file_path);
        std::thread::spawn(move || {
            if let Some(real_peaks) = extract_waveform_peaks(&path_clone, WAVEFORM_BARS) {
                let mut should_emit = false;
                if let Ok(mut g) = state_clone.core.lock() {
                    if g.active_session_id == session_id {
                        g.waveform = real_peaks;
                        should_emit = true;
                    }
                }
                if should_emit {
                    state_clone.emit_player();
                }
            }
        });
    }

    fn maybe_prebuffer_next_track(self: &Arc<Self>, expected_session: u64) {
        let candidate = {
            let mut g = self.core.lock().unwrap();
            if g.active_session_id != expected_session {
                return;
            }
            let Some(curr) = g.queue_index else {
                return;
            };
            let next_idx = if curr + 1 < g.queue.len() {
                Some(curr + 1)
            } else if g.repeat_mode == RepeatMode::All && !g.queue.is_empty() {
                Some(0)
            } else {
                None
            };
            let Some(idx) = next_idx else {
                return;
            };
            let Some(next_track) = g.queue.get(idx).cloned() else {
                return;
            };
            if next_track.source != TrackSource::Phone {
                return;
            }
            if g.prebuffered_next_id.as_deref() == Some(next_track.id.as_str()) {
                return;
            }
            let Some(song_id) = next_track.phone_song_id else {
                return;
            };
            let Some(paired) = g.config.paired_phone.clone() else {
                return;
            };
            g.prebuffered_next_id = Some(next_track.id.clone());
            (next_track.id, song_id, paired)
        };

        let pool = Arc::clone(&self.ram_pool);
        let state_clone = Arc::clone(self);
        std::thread::spawn(move || {
            let (track_id, song_id, paired) = candidate;
            if pool
                .get_or_start(&track_id, song_id, &paired.base_url, &paired.token)
                .is_ok()
            {
                state_clone.emit_phone_status();
            }
        });
    }

    fn handle_track_ended(self: &Arc<Self>, ended_session: u64) {
        let next_idx = {
            let g = self.core.lock().unwrap();
            if g.active_session_id != ended_session {
                return;
            }
            let Some(curr) = g.queue_index else {
                return;
            };
            match g.repeat_mode {
                RepeatMode::One => Some(curr),
                RepeatMode::All => {
                    if g.queue.is_empty() {
                        None
                    } else {
                        Some((curr + 1) % g.queue.len())
                    }
                }
                RepeatMode::Off => {
                    if curr + 1 < g.queue.len() {
                        Some(curr + 1)
                    } else {
                        None
                    }
                }
            }
        };

        if let Some(idx) = next_idx {
            self.start_playing_index(idx);
        } else {
            self.emit_player();
        }
    }

    fn trigger_rescan(self: &Arc<Self>) {
        let dirs = {
            let mut g = self.core.lock().unwrap();
            g.is_scanning = true;
            g.config.music_dirs.clone()
        };
        self.emit_library();

        let state_clone = Arc::clone(self);
        let art_dir = self.art_cache_dir.clone();

        std::thread::spawn(move || {
            let scanned = scan_directories(&dirs, &art_dir);
            {
                let mut g = state_clone.core.lock().unwrap();
                g.local_tracks = scanned;
                g.is_scanning = false;
            }
            state_clone.emit_library();
        });
    }

    fn refresh_phone_library_blocking(&self, paired: &PairedPhoneConfig) -> Result<(), String> {
        let info = fetch_companion_info(paired)?;
        let fetched = fetch_companion_library(paired)?;
        {
            let mut g = self.core.lock().unwrap();
            if let Some(saved) = g.config.paired_phone.as_mut() {
                if !info.device_name.is_empty() {
                    saved.device_name = info.device_name;
                }
            }
            g.phone_tracks = fetched.tracks;
            g.phone_playlists = fetched.playlists;
            g.phone_favorite_ids = fetched.favorite_ids;
            g.phone_connected = true;
            g.phone_error = None;
            save_config(&self.config_path, &g.config);
        }
        self.emit_library();
        self.emit_phone_status();
        Ok(())
    }

    fn execute_remote_command(self: &Arc<Self>, cmd: RemoteCommandWire) {
        match cmd.action.as_str() {
            "handoff_queue" => {
                // Ensure phone library is synced if empty
                let needs_sync = {
                    let g = self.core.lock().unwrap();
                    g.phone_tracks.is_empty() && g.config.paired_phone.is_some()
                };
                if needs_sync {
                    let paired = self.core.lock().unwrap().config.paired_phone.clone();
                    if let Some(p) = paired {
                        let _ = self.refresh_phone_library_blocking(&p);
                    }
                }

                let play_idx = {
                    let mut g = self.core.lock().unwrap();
                    g.remote_controlling = true;
                    let list: Vec<Track> = cmd
                        .song_ids
                        .iter()
                        .filter_map(|id| {
                            let key = format!("phone_{id}");
                            g.phone_tracks.iter().find(|t| t.id == key).cloned()
                        })
                        .collect();

                    if list.is_empty() {
                        return;
                    }

                    if let Some(s) = cmd.shuffle {
                        g.shuffle = s;
                    }
                    if let Some(rep) = &cmd.repeat_mode {
                        g.repeat_mode = match rep.to_ascii_lowercase().as_str() {
                            "all" => RepeatMode::All,
                            "one" => RepeatMode::One,
                            _ => RepeatMode::Off,
                        };
                    }

                    let idx = cmd.start_index.min(list.len() - 1);
                    g.original_queue = list.clone();
                    g.queue = list;
                    idx
                };

                self.start_playing_index_at(play_idx, cmd.position_ms);
            }

            "play" => {
                let has_curr = self.core.lock().unwrap().queue_index.is_some();
                if has_curr {
                    self.audio.send(AudioCommand::Resume);
                    self.audio.telemetry.is_playing.store(true, Ordering::Relaxed);
                    self.emit_player();
                    self.push_remote_state_async();
                }
            }

            "pause" => {
                self.audio.send(AudioCommand::Pause);
                self.audio.telemetry.is_playing.store(false, Ordering::Relaxed);
                self.emit_player();
                self.push_remote_state_async();
            }

            "toggle_play" => {
                let playing = self.audio.telemetry.is_playing.load(Ordering::Relaxed);
                if playing {
                    self.audio.send(AudioCommand::Pause);
                    self.audio.telemetry.is_playing.store(false, Ordering::Relaxed);
                } else {
                    self.audio.send(AudioCommand::Resume);
                    self.audio.telemetry.is_playing.store(true, Ordering::Relaxed);
                }
                self.emit_player();
                self.push_remote_state_async();
            }

            "next" => {
                let target = {
                    let g = self.core.lock().unwrap();
                    if g.queue.is_empty() {
                        None
                    } else {
                        let curr = g.queue_index.unwrap_or(0);
                        if curr + 1 < g.queue.len() {
                            Some(curr + 1)
                        } else if g.repeat_mode != RepeatMode::Off {
                            Some(0)
                        } else {
                            None
                        }
                    }
                };
                if let Some(idx) = target {
                    self.start_playing_index(idx);
                }
            }

            "prev" => {
                let pos = self.audio.telemetry.position_ms.load(Ordering::Relaxed);
                if pos > 3_500 {
                    self.audio.send(AudioCommand::Seek(0));
                    self.audio.telemetry.position_ms.store(0, Ordering::Relaxed);
                    self.emit_player();
                    self.push_remote_state_async();
                } else {
                    let target = {
                        let g = self.core.lock().unwrap();
                        if g.queue.is_empty() {
                            None
                        } else {
                            let curr = g.queue_index.unwrap_or(0);
                            Some(curr.saturating_sub(1))
                        }
                    };
                    if let Some(idx) = target {
                        self.start_playing_index(idx);
                    }
                }
            }

            "jump_index" => {
                let valid = cmd.start_index < self.core.lock().unwrap().queue.len();
                if valid {
                    self.start_playing_index(cmd.start_index);
                }
            }

            "seek" => {
                self.audio.send(AudioCommand::Seek(cmd.position_ms));
                self.audio
                    .telemetry
                    .position_ms
                    .store(cmd.position_ms, Ordering::Relaxed);
                self.emit_player();
                self.push_remote_state_async();
            }

            "set_shuffle" => {
                if let Some(s) = cmd.shuffle {
                    self.core.lock().unwrap().shuffle = s;
                    self.emit_player();
                    self.push_remote_state_async();
                }
            }

            "set_repeat" => {
                if let Some(rep) = &cmd.repeat_mode {
                    self.core.lock().unwrap().repeat_mode = match rep.to_ascii_lowercase().as_str() {
                        "all" => RepeatMode::All,
                        "one" => RepeatMode::One,
                        _ => RepeatMode::Off,
                    };
                    self.emit_player();
                    self.push_remote_state_async();
                }
            }

            "stop_remote" => {
                {
                    let mut g = self.core.lock().unwrap();
                    g.remote_controlling = false;
                }
                self.audio.send(AudioCommand::Pause);
                self.audio.telemetry.is_playing.store(false, Ordering::Relaxed);
                self.emit_player();
            }

            _ => {}
        }
    }
}

// ── Tauri IPC Commands ───────────────────────────────────────────────────────

#[tauri::command]
fn get_library(state: State<'_, Arc<AppState>>) -> LibrarySnapshot {
    state.snapshot_library()
}

#[tauri::command]
fn get_player_state(state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    state.snapshot_player()
}

#[tauri::command]
fn get_app_config(state: State<'_, Arc<AppState>>) -> AppConfig {
    state.core.lock().unwrap().config.clone()
}

#[tauri::command]
fn set_theme(theme: String, state: State<'_, Arc<AppState>>) -> AppConfig {
    let mut g = state.core.lock().unwrap();
    g.config.theme = match theme.as_str() {
        "light" | "dark" | "amoled" => theme,
        _ => "dark".to_string(),
    };
    save_config(&state.config_path, &g.config);
    g.config.clone()
}

#[tauri::command]
fn set_user_name(name: String, state: State<'_, Arc<AppState>>) -> AppConfig {
    let mut g = state.core.lock().unwrap();
    g.config.user_name = name.trim().to_string();
    save_config(&state.config_path, &g.config);
    g.config.clone()
}

#[tauri::command]
fn add_music_dir(path: String, state: State<'_, Arc<AppState>>) -> LibrarySnapshot {
    let trimmed = path.trim().to_string();
    if !trimmed.is_empty() {
        let mut g = state.core.lock().unwrap();
        if !g
            .config
            .music_dirs
            .iter()
            .any(|d| d.eq_ignore_ascii_case(&trimmed))
        {
            g.config.music_dirs.push(trimmed);
            save_config(&state.config_path, &g.config);
        }
    }
    state.inner().trigger_rescan();
    state.snapshot_library()
}

#[tauri::command]
fn remove_music_dir(path: String, state: State<'_, Arc<AppState>>) -> LibrarySnapshot {
    {
        let mut g = state.core.lock().unwrap();
        g.config
            .music_dirs
            .retain(|d| !d.eq_ignore_ascii_case(&path));
        save_config(&state.config_path, &g.config);
    }
    state.inner().trigger_rescan();
    state.snapshot_library()
}

#[tauri::command]
fn rescan_library(state: State<'_, Arc<AppState>>) -> LibrarySnapshot {
    state.inner().trigger_rescan();
    state.snapshot_library()
}

// ── Phone Companion Discovery, Pairing & Sync Commands ───────────────────────

#[tauri::command]
async fn discover_phones() -> Result<Vec<DiscoveredPhone>, String> {
    tokio::task::spawn_blocking(discover_companion_phones)
        .await
        .map_err(|e| format!("Discovery task failed: {e}"))
}

#[tauri::command]
fn get_phone_status(state: State<'_, Arc<AppState>>) -> PhoneConnectionStatus {
    state.snapshot_phone_status()
}

#[tauri::command]
async fn pair_phone(
    base_url: String,
    pin: String,
    client_name: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<PhoneConnectionStatus, String> {
    let app_state = Arc::clone(state.inner());
    let name = client_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            std::env::var("COMPUTERNAME")
                .or_else(|_| std::env::var("HOSTNAME"))
                .unwrap_or_else(|_| "Noma Desktop".to_string())
        });

    tokio::task::spawn_blocking(move || {
        let paired = pair_with_companion(&base_url, &pin, &name)?;
        {
            let mut g = app_state.core.lock().unwrap();
            g.config.paired_phone = Some(paired.clone());
            save_config(&app_state.config_path, &g.config);
        }
        app_state.ram_pool.clear();
        app_state.refresh_phone_library_blocking(&paired)?;
        Ok(app_state.snapshot_phone_status())
    })
    .await
    .map_err(|e| format!("Pair task failed: {e}"))?
}

#[tauri::command]
async fn sync_phone_library(state: State<'_, Arc<AppState>>) -> Result<PhoneConnectionStatus, String> {
    let app_state = Arc::clone(state.inner());
    let paired = app_state
        .core
        .lock()
        .unwrap()
        .config
        .paired_phone
        .clone()
        .ok_or_else(|| "No paired phone configured".to_string())?;

    tokio::task::spawn_blocking(move || {
        if let Err(err) = app_state.refresh_phone_library_blocking(&paired) {
            if let Ok(mut g) = app_state.core.lock() {
                g.phone_connected = false;
                g.phone_error = Some(err.clone());
            }
            app_state.emit_phone_status();
            return Err(err);
        }
        Ok(app_state.snapshot_phone_status())
    })
    .await
    .map_err(|e| format!("Sync task failed: {e}"))?
}

#[tauri::command]
fn disconnect_phone(state: State<'_, Arc<AppState>>) -> PhoneConnectionStatus {
    let mut stop_audio = false;
    {
        let mut g = state.core.lock().unwrap();
        g.config.paired_phone = None;
        g.phone_connected = false;
        g.phone_error = None;
        g.phone_tracks.clear();
        g.phone_playlists.clear();
        g.phone_favorite_ids.clear();
        save_config(&state.config_path, &g.config);

        if g.queue_index
            .and_then(|i| g.queue.get(i))
            .map(|t| t.source == TrackSource::Phone)
            .unwrap_or(false)
        {
            stop_audio = true;
            g.queue.retain(|t| t.source != TrackSource::Phone);
            g.original_queue.retain(|t| t.source != TrackSource::Phone);
            g.queue_index = if g.queue.is_empty() { None } else { Some(0) };
        } else {
            let curr_id = g.queue_index.and_then(|i| g.queue.get(i)).map(|t| t.id.clone());
            g.queue.retain(|t| t.source != TrackSource::Phone);
            g.original_queue.retain(|t| t.source != TrackSource::Phone);
            if let Some(cid) = curr_id {
                g.queue_index = g.queue.iter().position(|t| t.id == cid);
            }
        }
    }

    state.ram_pool.clear();
    if stop_audio {
        state.audio.send(AudioCommand::Stop);
        state.emit_player();
    }
    state.emit_library();
    state.emit_phone_status();
    state.snapshot_phone_status()
}

// ── Playback & Queue Commands ────────────────────────────────────────────────

#[tauri::command]
fn play_queue(
    track_ids: Vec<String>,
    start_index: usize,
    shuffle_now: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> PlayerStateSnapshot {
    let play_idx = {
        let mut g = state.core.lock().unwrap();
        let all = g.merged_tracks();
        let mut list: Vec<Track> = track_ids
            .iter()
            .filter_map(|id| all.iter().find(|t| &t.id == id).cloned())
            .collect();
        if list.is_empty() {
            return state.snapshot_player();
        }
        let clamped_idx = start_index.min(list.len() - 1);
        g.original_queue = list.clone();

        if let Some(s) = shuffle_now {
            g.shuffle = s;
        }

        if g.shuffle {
            let chosen = list.remove(clamped_idx);
            let mut rng = rand::thread_rng();
            list.shuffle(&mut rng);
            list.insert(0, chosen);
            g.queue = list;
            0
        } else {
            g.queue = list;
            clamped_idx
        }
    };

    state.inner().start_playing_index(play_idx);
    state.snapshot_player()
}

#[tauri::command]
fn play_track(track_id: String, state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    let (ids, idx) = {
        let g = state.core.lock().unwrap();
        // Keep queue scoped to the same source (Phone vs Local) when single-clicking a track
        let target_source = g.find_track(&track_id).map(|t| t.source);
        let pool: Vec<Track> = match target_source {
            Some(TrackSource::Phone) => g.phone_tracks.clone(),
            Some(TrackSource::Local) => g.local_tracks.clone(),
            None => g.merged_tracks(),
        };
        let ids: Vec<String> = pool.iter().map(|t| t.id.clone()).collect();
        let idx = pool.iter().position(|t| t.id == track_id).unwrap_or(0);
        (ids, idx)
    };
    play_queue(ids, idx, None, state)
}

#[tauri::command]
fn toggle_play_pause(state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    let is_playing = state.audio.telemetry.is_playing.load(Ordering::Relaxed);
    if is_playing {
        state.audio.send(AudioCommand::Pause);
        state.audio.telemetry.is_playing.store(false, Ordering::Relaxed);
    } else {
        let has_current = state.core.lock().unwrap().queue_index.is_some();
        if has_current {
            state.audio.send(AudioCommand::Resume);
            state.audio.telemetry.is_playing.store(true, Ordering::Relaxed);
        } else {
            let first_id = state
                .core
                .lock()
                .unwrap()
                .merged_tracks()
                .first()
                .map(|t| t.id.clone());
            if let Some(id) = first_id {
                return play_track(id, state);
            }
        }
    }
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn next_track(state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    let target = {
        let g = state.core.lock().unwrap();
        if g.queue.is_empty() {
            None
        } else {
            let curr = g.queue_index.unwrap_or(0);
            if curr + 1 < g.queue.len() {
                Some(curr + 1)
            } else if g.repeat_mode != RepeatMode::Off {
                Some(0)
            } else {
                None
            }
        }
    };
    if let Some(idx) = target {
        state.inner().start_playing_index(idx);
    }
    state.snapshot_player()
}

#[tauri::command]
fn prev_track(state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    let pos_ms = state.audio.telemetry.position_ms.load(Ordering::Relaxed);
    if pos_ms > 3_500 {
        state.audio.send(AudioCommand::Seek(0));
        state.audio.telemetry.position_ms.store(0, Ordering::Relaxed);
        state.emit_player();
        return state.snapshot_player();
    }

    let target = {
        let g = state.core.lock().unwrap();
        if g.queue.is_empty() {
            None
        } else {
            let curr = g.queue_index.unwrap_or(0);
            if curr > 0 {
                Some(curr - 1)
            } else if g.repeat_mode == RepeatMode::All {
                Some(g.queue.len() - 1)
            } else {
                Some(0)
            }
        }
    };
    if let Some(idx) = target {
        state.inner().start_playing_index(idx);
    }
    state.snapshot_player()
}

#[tauri::command]
fn seek_to(position_ms: u64, state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    state.audio.send(AudioCommand::Seek(position_ms));
    state
        .audio
        .telemetry
        .position_ms
        .store(position_ms, Ordering::Relaxed);
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn set_volume(volume: f32, state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    let clamped = volume.clamp(0.0, 1.0);
    state.audio.send(AudioCommand::SetVolume(clamped));
    state
        .audio
        .telemetry
        .volume_bits
        .store(clamped.to_bits(), Ordering::Relaxed);
    {
        let mut g = state.core.lock().unwrap();
        g.config.volume = clamped;
        save_config(&state.config_path, &g.config);
    }
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn toggle_shuffle(state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    {
        let mut g = state.core.lock().unwrap();
        g.shuffle = !g.shuffle;
        let current_id = g.queue_index.and_then(|i| g.queue.get(i)).map(|t| t.id.clone());

        if g.shuffle && g.queue.len() > 1 {
            if let Some(curr_id) = current_id {
                let mut rest: Vec<Track> = g
                    .queue
                    .iter()
                    .filter(|t| t.id != curr_id)
                    .cloned()
                    .collect();
                let current_track = g.queue.iter().find(|t| t.id == curr_id).cloned();
                let mut rng = rand::thread_rng();
                rest.shuffle(&mut rng);
                if let Some(ct) = current_track {
                    rest.insert(0, ct);
                    g.queue = rest;
                    g.queue_index = Some(0);
                }
            }
        } else if !g.shuffle && !g.original_queue.is_empty() {
            g.queue = g.original_queue.clone();
            if let Some(curr_id) = current_id {
                g.queue_index = g.queue.iter().position(|t| t.id == curr_id);
            }
        }
        g.prebuffered_next_id = None;
    }
    let session = state.core.lock().unwrap().active_session_id;
    state.inner().maybe_prebuffer_next_track(session);
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn cycle_repeat_mode(state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    {
        let mut g = state.core.lock().unwrap();
        g.repeat_mode = g.repeat_mode.next();
    }
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn set_output_device(device_name: Option<String>, state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    state.audio.send(AudioCommand::SetOutputDevice(device_name));
    std::thread::sleep(Duration::from_millis(60));
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn enqueue_next(track_id: String, state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    {
        let mut g = state.core.lock().unwrap();
        if let Some(track) = g.find_track(&track_id) {
            let insert_at = g.queue_index.map(|i| (i + 1).min(g.queue.len())).unwrap_or(0);
            g.queue.insert(insert_at, track.clone());
            let orig_pos = insert_at.min(g.original_queue.len());
            g.original_queue.insert(orig_pos, track);
            g.prebuffered_next_id = None;
        }
    }
    let session = state.core.lock().unwrap().active_session_id;
    state.inner().maybe_prebuffer_next_track(session);
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn enqueue_end(track_id: String, state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    {
        let mut g = state.core.lock().unwrap();
        if let Some(track) = g.find_track(&track_id) {
            g.queue.push(track.clone());
            g.original_queue.push(track);
        }
    }
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn jump_to_queue_index(index: usize, state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    let valid = index < state.core.lock().unwrap().queue.len();
    if valid {
        state.inner().start_playing_index(index);
    }
    state.snapshot_player()
}

#[tauri::command]
fn remove_from_queue(index: usize, state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    let mut should_stop = false;
    let mut restart_idx: Option<usize> = None;

    {
        let mut g = state.core.lock().unwrap();
        if index < g.queue.len() {
            g.queue.remove(index);
            g.prebuffered_next_id = None;
            if let Some(curr) = g.queue_index {
                if g.queue.is_empty() {
                    g.queue_index = None;
                    should_stop = true;
                } else if index < curr {
                    g.queue_index = Some(curr - 1);
                } else if index == curr {
                    restart_idx = Some(curr.min(g.queue.len() - 1));
                }
            }
        }
    }

    if should_stop {
        state.audio.send(AudioCommand::Stop);
        state.emit_player();
    } else if let Some(idx) = restart_idx {
        state.inner().start_playing_index(idx);
    } else {
        state.emit_player();
    }
    state.snapshot_player()
}

#[tauri::command]
fn reorder_queue(from_index: usize, to_index: usize, state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    {
        let mut g = state.core.lock().unwrap();
        if from_index < g.queue.len() && to_index < g.queue.len() && from_index != to_index {
            let item = g.queue.remove(from_index);
            g.queue.insert(to_index, item);
            g.prebuffered_next_id = None;
            if let Some(curr) = g.queue_index {
                g.queue_index = Some(if curr == from_index {
                    to_index
                } else if from_index < curr && to_index >= curr {
                    curr - 1
                } else if from_index > curr && to_index <= curr {
                    curr + 1
                } else {
                    curr
                });
            }
        }
    }
    let session = state.core.lock().unwrap().active_session_id;
    state.inner().maybe_prebuffer_next_track(session);
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn clear_queue(state: State<'_, Arc<AppState>>) -> PlayerStateSnapshot {
    {
        let mut g = state.core.lock().unwrap();
        g.queue.clear();
        g.original_queue.clear();
        g.queue_index = None;
        g.waveform.clear();
        g.prebuffered_next_id = None;
    }
    state.audio.send(AudioCommand::Stop);
    state.emit_player();
    state.push_remote_state_async();
    state.snapshot_player()
}

#[tauri::command]
fn toggle_favorite(track_id: String, state: State<'_, Arc<AppState>>) -> LibrarySnapshot {
    {
        let mut g = state.core.lock().unwrap();
        if let Some(pos) = g.config.favorite_ids.iter().position(|id| id == &track_id) {
            g.config.favorite_ids.remove(pos);
        } else {
            g.config.favorite_ids.push(track_id);
        }
        save_config(&state.config_path, &g.config);
    }
    state.emit_library();
    state.snapshot_library()
}

#[tauri::command]
fn create_playlist(
    name: String,
    initial_track_ids: Option<Vec<String>>,
    state: State<'_, Arc<AppState>>,
) -> LibrarySnapshot {
    let trimmed = name.trim().to_string();
    if !trimmed.is_empty() {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let id = format!("pl_{now}_{}", rand::random::<u16>());
        let mut g = state.core.lock().unwrap();
        g.config.playlists.push(Playlist {
            id,
            name: trimmed,
            track_ids: initial_track_ids.unwrap_or_default(),
            created_at: now,
            source: TrackSource::Local,
            art_path: None,
        });
        save_config(&state.config_path, &g.config);
    }
    state.emit_library();
    state.snapshot_library()
}

#[tauri::command]
fn delete_playlist(playlist_id: String, state: State<'_, Arc<AppState>>) -> LibrarySnapshot {
    {
        let mut g = state.core.lock().unwrap();
        g.config.playlists.retain(|p| p.id != playlist_id);
        save_config(&state.config_path, &g.config);
    }
    state.emit_library();
    state.snapshot_library()
}

#[tauri::command]
fn rename_playlist(playlist_id: String, new_name: String, state: State<'_, Arc<AppState>>) -> LibrarySnapshot {
    let trimmed = new_name.trim().to_string();
    if !trimmed.is_empty() {
        let mut g = state.core.lock().unwrap();
        if let Some(pl) = g.config.playlists.iter_mut().find(|p| p.id == playlist_id) {
            pl.name = trimmed;
            save_config(&state.config_path, &g.config);
        }
    }
    state.emit_library();
    state.snapshot_library()
}

#[tauri::command]
fn add_track_to_playlist(playlist_id: String, track_id: String, state: State<'_, Arc<AppState>>) -> LibrarySnapshot {
    {
        let mut g = state.core.lock().unwrap();
        if let Some(pl) = g.config.playlists.iter_mut().find(|p| p.id == playlist_id) {
            if !pl.track_ids.contains(&track_id) {
                pl.track_ids.push(track_id);
                save_config(&state.config_path, &g.config);
            }
        }
    }
    state.emit_library();
    state.snapshot_library()
}

#[tauri::command]
fn remove_track_from_playlist(playlist_id: String, track_id: String, state: State<'_, Arc<AppState>>) -> LibrarySnapshot {
    {
        let mut g = state.core.lock().unwrap();
        if let Some(pl) = g.config.playlists.iter_mut().find(|p| p.id == playlist_id) {
            pl.track_ids.retain(|id| id != &track_id);
            save_config(&state.config_path, &g.config);
        }
    }
    state.emit_library();
    state.snapshot_library()
}

// ── Phase 4: 2-Way Wireless Music Transfer Commands ─────────────────────────

#[tauri::command]
fn get_transfers(state: State<'_, Arc<AppState>>) -> TransferSnapshot {
    state.transfers.snapshot()
}

#[tauri::command]
fn clear_completed_transfers(state: State<'_, Arc<AppState>>) -> TransferSnapshot {
    state.transfers.clear_finished();
    state.emit_transfers();
    state.transfers.snapshot()
}

#[tauri::command]
fn upload_paths_to_phone(
    state: State<'_, Arc<AppState>>,
    paths: Vec<String>,
    relative_dir: Option<String>,
) -> Result<TransferSnapshot, String> {
    let paired = {
        let g = state.core.lock().unwrap();
        if !g.phone_connected {
            return Err("Connect your phone first to upload music.".to_string());
        }
        g.config
            .paired_phone
            .clone()
            .ok_or_else(|| "No paired phone found.".to_string())?
    };

    let base_rel = relative_dir
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Music/Noma".to_string());
    let items = collect_upload_items_from_paths(&paths, &base_rel);
    if items.is_empty() {
        return Err("No supported audio files found in the selected paths.".to_string());
    }

    state.enqueue_uploads(paired, items);
    Ok(state.transfers.snapshot())
}

#[tauri::command]
fn upload_tracks_to_phone(
    state: State<'_, Arc<AppState>>,
    track_ids: Vec<String>,
    relative_dir: Option<String>,
    preserve_album_folders: Option<bool>,
) -> Result<TransferSnapshot, String> {
    let (paired, tracks) = {
        let g = state.core.lock().unwrap();
        if !g.phone_connected {
            return Err("Connect your phone first to upload music.".to_string());
        }
        let paired = g
            .config
            .paired_phone
            .clone()
            .ok_or_else(|| "No paired phone found.".to_string())?;
        let tracks: Vec<Track> = track_ids
            .iter()
            .filter_map(|id| g.local_tracks.iter().find(|t| &t.id == id).cloned())
            .collect();
        (paired, tracks)
    };

    let base_rel = relative_dir
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Music/Noma".to_string());
    let items =
        collect_upload_items_from_tracks(&tracks, &base_rel, preserve_album_folders.unwrap_or(true));
    if items.is_empty() {
        return Err("None of the selected local tracks were found on disk.".to_string());
    }

    state.enqueue_uploads(paired, items);
    Ok(state.transfers.snapshot())
}

#[tauri::command]
fn download_phone_tracks(
    state: State<'_, Arc<AppState>>,
    track_ids: Vec<String>,
    dest_dir: String,
    organize_by_album: Option<bool>,
) -> Result<TransferSnapshot, String> {
    let dest_path = PathBuf::from(dest_dir.trim());
    if dest_dir.trim().is_empty() {
        return Err("Please choose a destination folder on your PC.".to_string());
    }

    let (paired, tracks) = {
        let g = state.core.lock().unwrap();
        if !g.phone_connected {
            return Err("Connect your phone first to download music.".to_string());
        }
        let paired = g
            .config
            .paired_phone
            .clone()
            .ok_or_else(|| "No paired phone found.".to_string())?;
        let tracks: Vec<Track> = track_ids
            .iter()
            .filter_map(|id| g.phone_tracks.iter().find(|t| &t.id == id).cloned())
            .collect();
        (paired, tracks)
    };

    if tracks.is_empty() {
        return Err("No matching phone tracks found to download.".to_string());
    }

    let organize = organize_by_album.unwrap_or(true);
    let mut scheduled: Vec<(String, Track)> = Vec::with_capacity(tracks.len());
    for track in tracks {
        let id = state.transfers.next_id();
        state.transfers.add_job(TransferJob {
            id: id.clone(),
            direction: TransferDirection::PhoneToPc,
            title: track.title.clone(),
            subtitle: format!("{} · {}", track.artist, track.album),
            file_name: format!("{}.{}", track.title, track.codec.to_lowercase()),
            destination: dest_path.to_string_lossy().to_string(),
            bytes_transferred: 0,
            total_bytes: track.size_bytes,
            status: TransferStatus::Queued,
            error: None,
        });
        scheduled.push((id, track));
    }
    state.emit_transfers();

    let state_clone = Arc::clone(&state);
    std::thread::spawn(move || {
        let mut any_succeeded = false;
        for (job_id, track) in scheduled {
            state_clone.transfers.update_job(&job_id, |j| {
                j.status = TransferStatus::Transferring;
            });
            state_clone.emit_transfers();

            let progress_state = Arc::clone(&state_clone);
            let progress_id = job_id.clone();
            let res = download_phone_track_streaming(
                &paired,
                &track,
                &dest_path,
                organize,
                move |rec, total| {
                    progress_state.transfers.update_job(&progress_id, |j| {
                        j.bytes_transferred = rec;
                        j.total_bytes = total;
                    });
                    progress_state.emit_transfers();
                },
            );

            match res {
                Ok(saved_path) => {
                    any_succeeded = true;
                    let saved_name = saved_path
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_string();
                    state_clone.transfers.update_job(&job_id, |j| {
                        j.status = TransferStatus::Completed;
                        if !saved_name.is_empty() {
                            j.file_name = saved_name;
                        }
                        j.destination = saved_path.to_string_lossy().to_string();
                        j.bytes_transferred = j.total_bytes.max(j.bytes_transferred);
                        j.error = None;
                    });
                }
                Err(err) => {
                    state_clone.transfers.update_job(&job_id, |j| {
                        j.status = TransferStatus::Failed;
                        j.error = Some(err);
                    });
                }
            }
            state_clone.emit_transfers();
        }

        // If destination is inside a configured music directory, auto-rescan local library
        if any_succeeded {
            let should_rescan = {
                let g = state_clone.core.lock().unwrap();
                let dest_canon = dest_path
                    .canonicalize()
                    .unwrap_or_else(|_| dest_path.clone());
                g.config.music_dirs.iter().any(|d| {
                    let dir_canon = PathBuf::from(d)
                        .canonicalize()
                        .unwrap_or_else(|_| PathBuf::from(d));
                    dest_canon.starts_with(&dir_canon)
                })
            };
            if should_rescan {
                state_clone.trigger_rescan();
            }
        }
    });

    Ok(state.transfers.snapshot())
}

// ── Phase 4: Synced Lyrics (Embedded + LRCLIB) ──────────────────────────────

#[tauri::command]
async fn get_track_lyrics(
    state: State<'_, Arc<AppState>>,
    track_id: String,
) -> Result<LyricsPayload, String> {
    let track = {
        let g = state.core.lock().unwrap();
        g.find_track(&track_id)
            .ok_or_else(|| "Track not found".to_string())?
    };
    fetch_lyrics_for_track(&track).await
}

// ── Phase 4: Metadata Utility (5 Keyless Providers + Lofty Tag Writer) ──────

#[tauri::command]
async fn search_metadata_providers(
    title: String,
    artist: String,
    album: Option<String>,
) -> Result<Vec<MetadataCandidate>, String> {
    search_all_providers(&title, &artist, album.as_deref()).await
}

#[tauri::command]
fn read_track_embedded_lyrics(
    state: State<'_, Arc<AppState>>,
    track_id: String,
) -> Option<String> {
    let track = {
        let g = state.core.lock().unwrap();
        g.local_tracks.iter().find(|t| t.id == track_id).cloned()
    }?;
    read_embedded_lyrics(std::path::Path::new(&track.file_path))
}

#[tauri::command]
async fn save_track_tags(
    state: State<'_, Arc<AppState>>,
    update: TrackTagUpdate,
) -> Result<LibrarySnapshot, String> {
    let (track, art_cache_dir) = {
        let g = state.core.lock().unwrap();
        let t = g
            .local_tracks
            .iter()
            .find(|t| t.id == update.track_id)
            .cloned()
            .ok_or_else(|| "Only local PC tracks can have their tags written.".to_string())?;
        (t, state.art_cache_dir.clone())
    };

    let updated = write_track_tags(&track, &update, &art_cache_dir).await?;

    {
        let mut g = state.core.lock().unwrap();
        if let Some(slot) = g.local_tracks.iter_mut().find(|t| t.id == updated.id) {
            *slot = updated.clone();
        }
        for q_slot in g.queue.iter_mut() {
            if q_slot.id == updated.id {
                *q_slot = updated.clone();
            }
        }
        for oq_slot in g.original_queue.iter_mut() {
            if oq_slot.id == updated.id {
                *oq_slot = updated.clone();
            }
        }
    }

    state.emit_library();
    state.emit_player();
    Ok(state.snapshot_library())
}

#[tauri::command]
fn set_minimize_to_tray(state: State<'_, Arc<AppState>>, enabled: bool) -> AppConfig {
    let mut g = state.core.lock().unwrap();
    g.config.minimize_to_tray = enabled;
    save_config(&state.config_path, &g.config);
    g.config.clone()
}

// ── Tauri App Bootstrap ──────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let config_path = app_data_dir.join("noma_state.json");
            let art_cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| app_data_dir.join("cache"))
                .join("art");

            let config = load_config(&config_path);
            let initial_volume = config.volume;
            let saved_paired = config.paired_phone.clone();

            let core = Arc::new(Mutex::new(CoreState {
                config,
                local_tracks: Vec::new(),
                phone_tracks: Vec::new(),
                phone_playlists: Vec::new(),
                phone_favorite_ids: Vec::new(),
                phone_connected: false,
                phone_error: None,
                is_scanning: false,
                queue: Vec::new(),
                original_queue: Vec::new(),
                queue_index: None,
                shuffle: false,
                repeat_mode: RepeatMode::Off,
                waveform: Vec::new(),
                active_session_id: 0,
                prebuffered_next_id: None,
                remote_controlling: false,
            }));

            let app_state_holder: Arc<Mutex<Option<Arc<AppState>>>> = Arc::new(Mutex::new(None));
            let holder_for_cb = Arc::clone(&app_state_holder);

            let audio = Arc::new(AudioEngine::start(initial_volume, move |ended_session| {
                let maybe_state = holder_for_cb.lock().ok().and_then(|g| g.clone());
                if let Some(st) = maybe_state {
                    st.handle_track_ended(ended_session);
                }
            }));

            // Extract Win32 HWND for Windows SMTC (hardware media keys + lockscreen/taskbar overlay)
            let main_hwnd: Option<*mut std::ffi::c_void> = {
                #[cfg(target_os = "windows")]
                {
                    app.get_webview_window("main")
                        .and_then(|w| w.hwnd().ok())
                        .map(|h| h.0 as *mut std::ffi::c_void)
                }
                #[cfg(not(target_os = "windows"))]
                {
                    None
                }
            };

            let holder_for_smtc = Arc::clone(&app_state_holder);
            let media_controls = Arc::new(SystemMediaBridge::init(main_hwnd, move |action| {
                let maybe_state = holder_for_smtc.lock().ok().and_then(|g| g.clone());
                if let Some(st) = maybe_state {
                    st.handle_system_media_action(action);
                }
            }));

            let state = Arc::new(AppState {
                core,
                audio,
                ram_pool: Arc::new(RamBufferPool::new()),
                transfers: Arc::new(TransferManager::new()),
                media_controls,
                session_counter: Arc::new(AtomicU64::new(0)),
                config_path,
                art_cache_dir,
                app_handle: app.handle().clone(),
            });

            if let Ok(mut g) = app_state_holder.lock() {
                *g = Some(Arc::clone(&state));
            }

            // Trigger initial local library scan in background
            state.trigger_rescan();

            // Auto-reconnect previously paired phone in background if available
            if let Some(paired) = saved_paired {
                let reconnect_state = Arc::clone(&state);
                std::thread::spawn(move || {
                    if let Err(err) = reconnect_state.refresh_phone_library_blocking(&paired) {
                        if let Ok(mut g) = reconnect_state.core.lock() {
                            g.phone_connected = false;
                            g.phone_error = Some(err);
                        }
                        reconnect_state.emit_phone_status();
                    }
                });
            }

            // Periodic 120ms playback ticker + 50% next-track pre-buffer check + ~1.2s phone state sync
            let ticker_state = Arc::clone(&state);
            std::thread::spawn(move || {
                let mut tick_count: u32 = 0;
                loop {
                    std::thread::sleep(Duration::from_millis(120));
                    tick_count = tick_count.wrapping_add(1);
                    if ticker_state.audio.telemetry.is_playing.load(Ordering::Relaxed) {
                        ticker_state.emit_player();
                        let pos = ticker_state.audio.telemetry.position_ms.load(Ordering::Relaxed);
                        let dur = ticker_state.audio.telemetry.duration_ms.load(Ordering::Relaxed);
                        if dur > 0 && pos >= dur / 2 {
                            let session = ticker_state.core.lock().unwrap().active_session_id;
                            ticker_state.maybe_prebuffer_next_track(session);
                        }
                        if tick_count % 10 == 0 {
                            ticker_state.push_remote_state_async();
                        }
                    }
                }
            });

            // Background Long-Poll Worker for Phone -> PC Spotify Connect Handoff & Remote Control
            let poll_state = Arc::clone(&state);
            std::thread::spawn(move || {
                let mut active_url: Option<String> = None;
                let mut last_seq: i64 = 0;

                loop {
                    let paired_opt = {
                        let g = poll_state.core.lock().unwrap();
                        if g.phone_connected {
                            g.config.paired_phone.clone()
                        } else {
                            None
                        }
                    };

                    let Some(paired) = paired_opt else {
                        active_url = None;
                        std::thread::sleep(Duration::from_millis(900));
                        continue;
                    };

                    let is_init = active_url.as_deref() != Some(paired.base_url.as_str());
                    match poll_remote_command(&paired, is_init, last_seq) {
                        Ok(resp) => {
                            active_url = Some(paired.base_url.clone());
                            last_seq = resp.latest_seq;
                            {
                                let mut g = poll_state.core.lock().unwrap();
                                g.remote_controlling = resp.is_routing_to_pc;
                            }
                            if let Some(cmd) = resp.command {
                                poll_state.execute_remote_command(cmd);
                            }
                        }
                        Err(_) => {
                            active_url = None;
                            std::thread::sleep(Duration::from_secs(2));
                        }
                    }
                }
            });

            app.manage(Arc::clone(&state));

            // System Tray Icon + Menu (Show, Play/Pause, Prev, Next, Quit)
            let show_item = MenuItemBuilder::with_id("tray_show", "Show NOMA").build(app)?;
            let toggle_item = MenuItemBuilder::with_id("tray_toggle", "Play / Pause").build(app)?;
            let prev_item = MenuItemBuilder::with_id("tray_prev", "Previous Track").build(app)?;
            let next_item = MenuItemBuilder::with_id("tray_next", "Next Track").build(app)?;
            let quit_item = MenuItemBuilder::with_id("tray_quit", "Quit NOMA").build(app)?;

            let tray_menu = MenuBuilder::new(app)
                .item(&show_item)
                .separator()
                .item(&toggle_item)
                .item(&prev_item)
                .item(&next_item)
                .separator()
                .item(&quit_item)
                .build()?;

            let tray_state = Arc::clone(&state);
            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .tooltip("NOMA Desktop")
                .show_menu_on_left_click(false)
                .on_menu_event(move |app_handle, event| match event.id().as_ref() {
                    "tray_show" => {
                        if let Some(win) = app_handle.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "tray_toggle" => {
                        tray_state.handle_system_media_action(SystemMediaAction::Toggle);
                    }
                    "tray_prev" => {
                        tray_state.handle_system_media_action(SystemMediaAction::Previous);
                    }
                    "tray_next" => {
                        tray_state.handle_system_media_action(SystemMediaAction::Next);
                    }
                    "tray_quit" => {
                        app_handle.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app_handle = tray.app_handle();
                        if let Some(win) = app_handle.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _tray = tray_builder.build(app)?;

            // Intercept close button when "Minimize to tray" is enabled
            let close_state = Arc::clone(&state);
            if let Some(win) = app.get_webview_window("main") {
                let win_for_close = win.clone();
                win.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        let hide_to_tray = close_state
                            .core
                            .lock()
                            .map(|g| g.config.minimize_to_tray)
                            .unwrap_or(true);
                        if hide_to_tray {
                            api.prevent_close();
                            let _ = win_for_close.hide();
                        }
                    }
                });
                let _ = win.show();
                let _ = win.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_library,
            get_player_state,
            get_app_config,
            set_theme,
            set_user_name,
            add_music_dir,
            remove_music_dir,
            rescan_library,
            discover_phones,
            get_phone_status,
            pair_phone,
            sync_phone_library,
            disconnect_phone,
            play_track,
            play_queue,
            toggle_play_pause,
            next_track,
            prev_track,
            seek_to,
            set_volume,
            toggle_shuffle,
            cycle_repeat_mode,
            set_output_device,
            enqueue_next,
            enqueue_end,
            jump_to_queue_index,
            remove_from_queue,
            reorder_queue,
            clear_queue,
            toggle_favorite,
            create_playlist,
            delete_playlist,
            rename_playlist,
            add_track_to_playlist,
            remove_track_from_playlist,
            get_transfers,
            clear_completed_transfers,
            upload_paths_to_phone,
            upload_tracks_to_phone,
            download_phone_tracks,
            get_track_lyrics,
            search_metadata_providers,
            read_track_embedded_lyrics,
            save_track_tags,
            set_minimize_to_tray,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Noma Desktop");
}
