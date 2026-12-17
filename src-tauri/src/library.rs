use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, PictureType};
use lofty::probe::Probe;
use lofty::tag::Accessor;
use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::models::{AppConfig, Track, TrackSource};

const SUPPORTED_EXTENSIONS: &[&str] = &[
    "flac", "wav", "aif", "aiff", "alac", "m4a", "mp3", "aac", "ogg", "opus",
];

const FOLDER_COVER_CANDIDATES: &[&str] = &[
    "cover.jpg",
    "cover.jpeg",
    "cover.png",
    "folder.jpg",
    "folder.jpeg",
    "folder.png",
    "front.jpg",
    "front.png",
    "album.jpg",
    "album.png",
];

pub fn is_supported_audio_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            let lower = ext.to_ascii_lowercase();
            SUPPORTED_EXTENSIONS.contains(&lower.as_str())
        })
        .unwrap_or(false)
}

pub fn stable_local_track_id(path: &Path) -> String {
    let normalized = path
        .canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .to_lowercase();
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = hasher.finalize();
    format!("local_{}", hex_prefix(&digest, 8))
}

fn hex_prefix(bytes: &[u8], byte_len: usize) -> String {
    bytes
        .iter()
        .take(byte_len)
        .map(|b| format!("{:02x}", b))
        .collect()
}

pub fn scan_directories(dirs: &[String], art_cache_dir: &Path) -> Vec<Track> {
    let _ = fs::create_dir_all(art_cache_dir);
    let mut seen_ids = HashSet::new();
    let mut tracks = Vec::new();

    for dir in dirs {
        let root = PathBuf::from(dir);
        if !root.exists() {
            continue;
        }
        for entry in WalkDir::new(&root)
            .follow_links(false)
            .into_iter()
            .filter_map(Result::ok)
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            if !is_supported_audio_file(path) {
                continue;
            }
            let id = stable_local_track_id(path);
            if !seen_ids.insert(id.clone()) {
                continue;
            }
            if let Some(track) = read_track_metadata(path, id, art_cache_dir) {
                tracks.push(track);
            }
        }
    }

    tracks.sort_by(|a, b| {
        a.album
            .to_lowercase()
            .cmp(&b.album.to_lowercase())
            .then_with(|| a.track_number.unwrap_or(9999).cmp(&b.track_number.unwrap_or(9999)))
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });

    tracks
}

pub fn read_track_metadata(path: &Path, id: String, art_cache_dir: &Path) -> Option<Track> {
    let metadata = fs::metadata(path).ok()?;
    let size_bytes = metadata.len();
    let ext_codec = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("AUDIO")
        .to_ascii_uppercase();

    let fallback_title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown Track")
        .to_string();

    let fallback_album = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown Album")
        .to_string();

    let probed = Probe::open(path).ok().and_then(|p| p.read().ok());

    let mut title = fallback_title;
    let mut artist = "Unknown Artist".to_string();
    let mut album = fallback_album;
    let mut album_artist: Option<String> = None;
    let mut genre: Option<String> = None;
    let mut year: Option<u32> = None;
    let mut track_number: Option<u32> = None;
    let mut duration_ms: u64 = 0;
    let mut bitrate_kbps: Option<u32> = None;
    let mut sample_rate_hz: Option<u32> = None;
    let mut bit_depth: Option<u8> = None;
    let mut art_path: Option<String> = None;

    if let Some(tagged) = probed {
        let props = tagged.properties();
        duration_ms = props.duration().as_millis() as u64;
        bitrate_kbps = props.audio_bitrate().or_else(|| props.overall_bitrate());
        sample_rate_hz = props.sample_rate();
        bit_depth = props.bit_depth();

        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(t) = tag.title().filter(|s| !s.trim().is_empty()) {
                title = t.trim().to_string();
            }
            if let Some(a) = tag.artist().filter(|s| !s.trim().is_empty()) {
                artist = a.trim().to_string();
            }
            if let Some(al) = tag.album().filter(|s| !s.trim().is_empty()) {
                album = al.trim().to_string();
            }
            if let Some(g) = tag.genre().filter(|s| !s.trim().is_empty()) {
                genre = Some(g.trim().to_string());
            }
            year = tag.year();
            track_number = tag.track();

            if let Some(aa) = tag
                .get_string(&lofty::tag::ItemKey::AlbumArtist)
                .filter(|s| !s.trim().is_empty())
            {
                album_artist = Some(aa.trim().to_string());
            }

            let pictures = tag.pictures();
            let chosen = pictures
                .iter()
                .find(|p| p.pic_type() == PictureType::CoverFront)
                .or_else(|| pictures.first());

            if let Some(pic) = chosen {
                art_path = cache_cover_bytes(pic.data(), pic.mime_type(), art_cache_dir);
            }
        }
    }

    if art_path.is_none() {
        art_path = find_folder_cover(path, art_cache_dir);
    }

    Some(Track {
        id,
        title,
        artist,
        album,
        album_artist,
        genre,
        year,
        track_number,
        duration_ms,
        codec: normalize_codec(&ext_codec),
        bitrate_kbps,
        sample_rate_hz,
        bit_depth,
        size_bytes,
        file_path: path.to_string_lossy().to_string(),
        art_path,
        source: TrackSource::Local,
        phone_song_id: None,
    })
}

fn normalize_codec(ext: &str) -> String {
    match ext {
        "M4A" => "AAC / ALAC".to_string(),
        "AIF" | "AIFF" => "AIFF".to_string(),
        other => other.to_string(),
    }
}

fn cache_cover_bytes(
    bytes: &[u8],
    mime: Option<&MimeType>,
    art_cache_dir: &Path,
) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    let ext = match mime {
        Some(MimeType::Png) => "png",
        Some(MimeType::Unknown(s)) if s.to_ascii_lowercase().contains("webp") => "webp",
        _ => {
            if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
                "png"
            } else {
                "jpg"
            }
        }
    };
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let hash = hex_prefix(&hasher.finalize(), 10);
    let out_path = art_cache_dir.join(format!("{hash}.{ext}"));
    if !out_path.exists() {
        if fs::write(&out_path, bytes).is_err() {
            return None;
        }
    }
    Some(out_path.to_string_lossy().to_string())
}

fn find_folder_cover(track_path: &Path, art_cache_dir: &Path) -> Option<String> {
    let dir = track_path.parent()?;
    for candidate in FOLDER_COVER_CANDIDATES {
        let p = dir.join(candidate);
        if p.is_file() {
            if let Ok(bytes) = fs::read(&p) {
                return cache_cover_bytes(&bytes, None, art_cache_dir);
            }
        }
    }
    None
}

pub fn load_config(config_path: &Path) -> AppConfig {
    match fs::read_to_string(config_path) {
        Ok(raw) => serde_json::from_str::<AppConfig>(&raw).unwrap_or_default(),
        Err(_) => AppConfig::default(),
    }
}

pub fn save_config(config_path: &Path, config: &AppConfig) {
    if let Some(parent) = config_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(serialized) = serde_json::to_string_pretty(config) {
        let _ = fs::write(config_path, serialized);
    }
}

/// Deterministic fallback 52-bar editorial waveform envelope matching Noma Android's `WaveformScrubber`.
pub fn generate_fallback_waveform(track_id: &str, duration_ms: u64, bars: usize) -> Vec<f32> {
    if bars == 0 {
        return Vec::new();
    }
    let mut hasher = Sha256::new();
    hasher.update(track_id.as_bytes());
    hasher.update(duration_ms.to_le_bytes());
    let digest = hasher.finalize();

    let mut state = u64::from_le_bytes(digest[0..8].try_into().unwrap_or([1; 8]));
    let mut next_f64 = || -> f64 {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((state >> 11) as f64) / ((1u64 << 53) as f64)
    };

    let phase1 = next_f64() * std::f64::consts::TAU;
    let phase2 = next_f64() * std::f64::consts::TAU;
    let phase3 = next_f64() * std::f64::consts::TAU;
    let freq1 = 2.5 + next_f64() * 2.0;
    let freq2 = 5.0 + next_f64() * 3.0;

    let mut out = Vec::with_capacity(bars);
    for i in 0..bars {
        let t = if bars > 1 {
            i as f64 / (bars - 1) as f64
        } else {
            0.5
        };
        let intro = if t < 0.08 { (t / 0.08) * 0.7 + 0.3 } else { 1.0 };
        let outro = if t > 0.92 { ((1.0 - t) / 0.08) * 0.7 + 0.3 } else { 1.0 };

        let macro_wave = (t * std::f64::consts::PI * freq1 + phase1).sin() * 0.5
            + (t * std::f64::consts::PI * freq2 + phase2).cos() * 0.3
            + (t * std::f64::consts::PI * 11.0 + phase3).sin() * 0.2;
        let norm = (macro_wave + 1.0) * 0.5;
        let jitter = 0.55 + next_f64() * 0.45;
        let spike = if next_f64() > 0.85 { 0.22 } else { 0.0 };
        let amp = (((0.35 + 0.55 * norm) * jitter + spike).clamp(0.14, 1.0) * intro * outro) as f32;
        out.push(amp);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_waveform_has_exact_bar_count_and_bounds() {
        let bars = generate_fallback_waveform("local_abc123", 215_000, 52);
        assert_eq!(bars.len(), 52);
        assert!(bars.iter().all(|&v| (0.04..=1.0).contains(&v)));
        // Deterministic across calls
        assert_eq!(bars, generate_fallback_waveform("local_abc123", 215_000, 52));
    }

    #[test]
    fn audio_extension_filter_accepts_lossless_and_lossy() {
        assert!(is_supported_audio_file(Path::new("song.FLAC")));
        assert!(is_supported_audio_file(Path::new("song.wav")));
        assert!(is_supported_audio_file(Path::new("song.m4a")));
        assert!(is_supported_audio_file(Path::new("song.opus")));
        assert!(!is_supported_audio_file(Path::new("cover.jpg")));
        assert!(!is_supported_audio_file(Path::new("notes.txt")));
    }
}
