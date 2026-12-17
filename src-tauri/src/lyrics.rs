use std::path::Path;
use std::time::Duration;

use lofty::file::TaggedFileExt;
use lofty::probe::Probe;
use lofty::tag::ItemKey;
use serde::{Deserialize, Serialize};

use crate::models::{Track, TrackSource};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsLine {
    pub time_ms: u64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsPayload {
    pub track_id: String,
    pub source: String, // "embedded" | "lrclib" | "none"
    pub synced: bool,
    pub instrumental: bool,
    pub lines: Vec<LyricsLine>,
    pub plain: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibRecord {
    #[serde(default)]
    instrumental: bool,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

/// Parses standard LRC timestamps (`[mm:ss.xx]` or `[mm:ss.xxx]`), including multi-tag lines.
pub fn parse_lrc(raw: &str) -> Vec<LyricsLine> {
    let mut lines: Vec<LyricsLine> = Vec::new();
    for line in raw.lines() {
        let mut rest = line.trim();
        let mut timestamps: Vec<u64> = Vec::new();

        while rest.starts_with('[') {
            if let Some(close_idx) = rest.find(']') {
                let tag = &rest[1..close_idx];
                if let Some(ms) = parse_lrc_timestamp(tag) {
                    timestamps.push(ms);
                    rest = &rest[close_idx + 1..];
                    continue;
                }
            }
            break;
        }

        if timestamps.is_empty() {
            continue;
        }

        let text = rest.trim().to_string();
        for ts in timestamps {
            lines.push(LyricsLine {
                time_ms: ts,
                text: text.clone(),
            });
        }
    }

    lines.sort_by_key(|l| l.time_ms);
    lines
}

fn parse_lrc_timestamp(tag: &str) -> Option<u64> {
    let (min_str, sec_part) = tag.split_once(':')?;
    let mins: u64 = min_str.trim().parse().ok()?;
    let (sec_str, frac_str) = match sec_part.split_once('.') {
        Some((s, f)) => (s, Some(f)),
        None => match sec_part.split_once(':') {
            Some((s, f)) => (s, Some(f)),
            None => (sec_part, None),
        },
    };
    let secs: u64 = sec_str.trim().parse().ok()?;
    let millis: u64 = match frac_str {
        Some(f) => {
            let digits: String = f.chars().take_while(|c| c.is_ascii_digit()).collect();
            match digits.len() {
                0 => 0,
                1 => digits.parse::<u64>().ok()? * 100,
                2 => digits.parse::<u64>().ok()? * 10,
                _ => digits[..3].parse::<u64>().ok()?,
            }
        }
        None => 0,
    };
    Some(mins * 60_000 + secs * 1_000 + millis)
}

pub fn read_embedded_lyrics(path: &Path) -> Option<String> {
    let tagged = Probe::open(path).ok()?.read().ok()?;
    if let Some(tag) = tagged.primary_tag() {
        if let Some(s) = tag.get_string(&ItemKey::Lyrics) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    for tag in tagged.tags() {
        if let Some(s) = tag.get_string(&ItemKey::Lyrics) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("NomaDesktop/0.1.0 (https://github.com/noma-music)")
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

pub async fn fetch_lyrics_for_track(track: &Track) -> Result<LyricsPayload, String> {
    // 1. Check embedded lyrics for local files first
    if track.source == TrackSource::Local && !track.file_path.is_empty() {
        let path = Path::new(&track.file_path);
        if let Some(raw) = read_embedded_lyrics(path) {
            let parsed = parse_lrc(&raw);
            if !parsed.is_empty() {
                return Ok(LyricsPayload {
                    track_id: track.id.clone(),
                    source: "embedded".to_string(),
                    synced: true,
                    instrumental: false,
                    lines: parsed,
                    plain: Some(raw),
                });
            }
            return Ok(LyricsPayload {
                track_id: track.id.clone(),
                source: "embedded".to_string(),
                synced: false,
                instrumental: false,
                lines: Vec::new(),
                plain: Some(raw),
            });
        }
    }

    // 2. Query LRCLIB (/api/get exact match first, then /api/search fallback)
    let client = build_http_client()?;
    let duration_secs = (track.duration_ms / 1000).max(1);

    let mut params: Vec<(&str, String)> = vec![
        ("track_name", track.title.clone()),
        ("artist_name", track.artist.clone()),
        ("duration", duration_secs.to_string()),
    ];
    if !track.album.is_empty() && track.album != "Unknown Album" {
        params.push(("album_name", track.album.clone()));
    }

    if let Ok(resp) = client
        .get("https://lrclib.net/api/get")
        .query(&params)
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(rec) = resp.json::<LrcLibRecord>().await {
                if let Some(payload) = record_to_payload(&track.id, rec) {
                    return Ok(payload);
                }
            }
        }
    }

    // Fallback: /api/search
    let search_params = [
        ("track_name", track.title.as_str()),
        ("artist_name", track.artist.as_str()),
    ];
    if let Ok(resp) = client
        .get("https://lrclib.net/api/search")
        .query(&search_params)
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(records) = resp.json::<Vec<LrcLibRecord>>().await {
                // Prefer a record with synced lyrics first
                if let Some(rec) = records
                    .iter()
                    .find(|r| r.synced_lyrics.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false))
                {
                    let synced = rec.synced_lyrics.clone().unwrap_or_default();
                    let lines = parse_lrc(&synced);
                    if !lines.is_empty() {
                        return Ok(LyricsPayload {
                            track_id: track.id.clone(),
                            source: "lrclib".to_string(),
                            synced: true,
                            instrumental: rec.instrumental,
                            lines,
                            plain: rec.plain_lyrics.clone(),
                        });
                    }
                }
                if let Some(rec) = records.into_iter().next() {
                    if let Some(payload) = record_to_payload(&track.id, rec) {
                        return Ok(payload);
                    }
                }
            }
        }
    }

    Ok(LyricsPayload {
        track_id: track.id.clone(),
        source: "none".to_string(),
        synced: false,
        instrumental: false,
        lines: Vec::new(),
        plain: None,
    })
}

fn record_to_payload(track_id: &str, rec: LrcLibRecord) -> Option<LyricsPayload> {
    if rec.instrumental {
        return Some(LyricsPayload {
            track_id: track_id.to_string(),
            source: "lrclib".to_string(),
            synced: false,
            instrumental: true,
            lines: Vec::new(),
            plain: None,
        });
    }
    if let Some(synced) = rec.synced_lyrics.filter(|s| !s.trim().is_empty()) {
        let lines = parse_lrc(&synced);
        if !lines.is_empty() {
            return Some(LyricsPayload {
                track_id: track_id.to_string(),
                source: "lrclib".to_string(),
                synced: true,
                instrumental: false,
                lines,
                plain: rec.plain_lyrics,
            });
        }
    }
    if let Some(plain) = rec.plain_lyrics.filter(|s| !s.trim().is_empty()) {
        return Some(LyricsPayload {
            track_id: track_id.to_string(),
            source: "lrclib".to_string(),
            synced: false,
            instrumental: false,
            lines: Vec::new(),
            plain: Some(plain),
        });
    }
    None
}
