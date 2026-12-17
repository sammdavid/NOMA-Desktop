use serde::{Deserialize, Serialize};

use crate::phone::PairedPhoneConfig;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum TrackSource {
    #[default]
    Local,
    Phone,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub year: Option<u32>,
    pub track_number: Option<u32>,
    pub duration_ms: u64,
    pub codec: String,
    pub bitrate_kbps: Option<u32>,
    pub sample_rate_hz: Option<u32>,
    pub bit_depth: Option<u8>,
    pub size_bytes: u64,
    pub file_path: String,
    pub art_path: Option<String>,
    pub source: TrackSource,
    pub phone_song_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: String,
    pub name: String,
    pub track_ids: Vec<String>,
    pub created_at: u64,
    pub source: TrackSource,
    #[serde(default)]
    pub art_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum RepeatMode {
    #[default]
    Off,
    All,
    One,
}

impl RepeatMode {
    pub fn next(self) -> Self {
        match self {
            RepeatMode::Off => RepeatMode::All,
            RepeatMode::All => RepeatMode::One,
            RepeatMode::One => RepeatMode::Off,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerStateSnapshot {
    pub current_track: Option<Track>,
    pub is_playing: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub volume: f32,
    pub shuffle: bool,
    pub repeat_mode: RepeatMode,
    pub queue: Vec<Track>,
    pub queue_index: Option<usize>,
    pub waveform: Vec<f32>,
    pub live_level: f32,
    pub buffer_progress: f32,
    pub output_device: String,
    pub available_outputs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnapshot {
    pub tracks: Vec<Track>,
    pub playlists: Vec<Playlist>,
    pub favorite_ids: Vec<String>,
    pub recently_played_ids: Vec<String>,
    pub music_dirs: Vec<String>,
    pub is_scanning: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub theme: String,
    pub user_name: String,
    pub music_dirs: Vec<String>,
    pub playlists: Vec<Playlist>,
    pub favorite_ids: Vec<String>,
    pub recently_played_ids: Vec<String>,
    pub volume: f32,
    #[serde(default)]
    pub paired_phone: Option<PairedPhoneConfig>,
    #[serde(default = "default_true")]
    pub minimize_to_tray: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        let mut default_dirs = Vec::new();
        if let Some(music_dir) = dirs::audio_dir() {
            if music_dir.exists() {
                default_dirs.push(music_dir.to_string_lossy().to_string());
            }
        }
        Self {
            theme: "dark".to_string(),
            user_name: String::new(),
            music_dirs: default_dirs,
            playlists: Vec::new(),
            favorite_ids: Vec::new(),
            recently_played_ids: Vec::new(),
            volume: 0.85,
            paired_phone: None,
            minimize_to_tray: true,
        }
    }
}
