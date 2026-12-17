use std::fs;
use std::path::Path;
use std::time::Duration;

use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::library::read_track_metadata;
use crate::models::Track;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataCandidate {
    pub provider: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub year: Option<u32>,
    pub track_number: Option<u32>,
    pub cover_url: Option<String>,
    pub lyrics: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackTagUpdate {
    pub track_id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub year: Option<u32>,
    pub track_number: Option<u32>,
    pub lyrics: Option<String>,
    pub cover_url: Option<String>,
    pub cover_file_path: Option<String>,
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("NomaDesktop/0.1.0 (https://github.com/noma-music)")
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn parse_year_prefix(s: &str) -> Option<u32> {
    let digits: String = s.trim().chars().take(4).collect();
    if digits.len() == 4 && digits.chars().all(|c| c.is_ascii_digit()) {
        digits.parse::<u32>().ok()
    } else {
        None
    }
}

/// Queries all 5 keyless providers concurrently:
/// Apple Music (iTunes), Deezer, MusicBrainz (+ Cover Art Archive), TheAudioDB, and LRCLIB.
pub async fn search_all_providers(
    title: &str,
    artist: &str,
    album: Option<&str>,
) -> Result<Vec<MetadataCandidate>, String> {
    let client = build_client()?;
    let clean_title = title.trim();
    let clean_artist = artist.trim();
    let clean_album = album.unwrap_or("").trim();

    if clean_title.is_empty() && clean_artist.is_empty() {
        return Err("Enter a track title or artist to search.".to_string());
    }

    let (apple, deezer, mb, audiodb, lrclib) = tokio::join!(
        search_apple_music(&client, clean_title, clean_artist),
        search_deezer(&client, clean_title, clean_artist),
        search_musicbrainz(&client, clean_title, clean_artist, clean_album),
        search_theaudiodb(&client, clean_title, clean_artist),
        search_lrclib(&client, clean_title, clean_artist),
    );

    let mut results = Vec::new();
    results.extend(apple);
    results.extend(deezer);
    results.extend(mb);
    results.extend(audiodb);
    results.extend(lrclib);
    Ok(results)
}

async fn search_apple_music(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Vec<MetadataCandidate> {
    let term = format!("{artist} {title}").trim().to_string();
    let resp = match client
        .get("https://itunes.apple.com/search")
        .query(&[
            ("term", term.as_str()),
            ("media", "music"),
            ("entity", "song"),
            ("limit", "5"),
        ])
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };

    let json: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    let Some(arr) = json.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    arr.iter()
        .filter_map(|item| {
            let t = item.get("trackName")?.as_str()?.trim().to_string();
            let a = item.get("artistName")?.as_str()?.trim().to_string();
            let al = item
                .get("collectionName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let genre = item
                .get("primaryGenreName")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let year = item
                .get("releaseDate")
                .and_then(|v| v.as_str())
                .and_then(parse_year_prefix);
            let track_number = item
                .get("trackNumber")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32);
            let cover_url = item
                .get("artworkUrl100")
                .and_then(|v| v.as_str())
                .map(|u| u.replace("100x100bb", "600x600bb"));

            Some(MetadataCandidate {
                provider: "Apple Music".to_string(),
                title: t,
                artist: a.clone(),
                album: al,
                album_artist: Some(a),
                genre,
                year,
                track_number,
                cover_url,
                lyrics: None,
            })
        })
        .collect()
}

async fn search_deezer(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Vec<MetadataCandidate> {
    let query = if !artist.is_empty() && !title.is_empty() {
        format!("artist:\"{artist}\" track:\"{title}\"")
    } else {
        format!("{artist} {title}").trim().to_string()
    };

    let resp = match client
        .get("https://api.deezer.com/search")
        .query(&[("q", query.as_str()), ("limit", "5")])
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };

    let json: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    let Some(arr) = json.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    arr.iter()
        .filter_map(|item| {
            let t = item.get("title")?.as_str()?.trim().to_string();
            let a = item
                .get("artist")
                .and_then(|v| v.get("name"))
                .and_then(|v| v.as_str())?
                .trim()
                .to_string();
            let al = item
                .get("album")
                .and_then(|v| v.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let cover_url = item
                .get("album")
                .and_then(|v| {
                    v.get("cover_xl")
                        .or_else(|| v.get("cover_big"))
                        .or_else(|| v.get("cover_medium"))
                })
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let track_number = item
                .get("track_position")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32);

            Some(MetadataCandidate {
                provider: "Deezer".to_string(),
                title: t,
                artist: a.clone(),
                album: al,
                album_artist: Some(a),
                genre: None,
                year: None,
                track_number,
                cover_url,
                lyrics: None,
            })
        })
        .collect()
}

async fn search_musicbrainz(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
    album: &str,
) -> Vec<MetadataCandidate> {
    let mut parts = Vec::new();
    if !title.is_empty() {
        parts.push(format!("recording:\"{title}\""));
    }
    if !artist.is_empty() {
        parts.push(format!("artist:\"{artist}\""));
    }
    if !album.is_empty() && album != "Unknown Album" {
        parts.push(format!("release:\"{album}\""));
    }
    let query = parts.join(" AND ");

    let resp = match client
        .get("https://musicbrainz.org/ws/2/recording")
        .query(&[("query", query.as_str()), ("fmt", "json"), ("limit", "5")])
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };

    let json: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    let Some(arr) = json.get("recordings").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    arr.iter()
        .filter_map(|item| {
            let t = item.get("title")?.as_str()?.trim().to_string();
            let a = item
                .get("artist-credit")
                .and_then(|v| v.as_array())
                .and_then(|ac| ac.first())
                .and_then(|first| first.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or(artist)
                .trim()
                .to_string();

            let first_release = item
                .get("releases")
                .and_then(|v| v.as_array())
                .and_then(|rs| rs.first());

            let al = first_release
                .and_then(|r| r.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let year = first_release
                .and_then(|r| r.get("date"))
                .and_then(|v| v.as_str())
                .and_then(parse_year_prefix)
                .or_else(|| {
                    item.get("first-release-date")
                        .and_then(|v| v.as_str())
                        .and_then(parse_year_prefix)
                });
            let cover_url = first_release
                .and_then(|r| r.get("id"))
                .and_then(|v| v.as_str())
                .map(|mbid| format!("https://coverartarchive.org/release/{mbid}/front-500"));

            let genre = item
                .get("tags")
                .and_then(|v| v.as_array())
                .and_then(|tags| tags.first())
                .and_then(|tag| tag.get("name"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            Some(MetadataCandidate {
                provider: "MusicBrainz".to_string(),
                title: t,
                artist: a.clone(),
                album: al,
                album_artist: Some(a),
                genre,
                year,
                track_number: None,
                cover_url,
                lyrics: None,
            })
        })
        .collect()
}

async fn search_theaudiodb(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Vec<MetadataCandidate> {
    if title.is_empty() || artist.is_empty() {
        return Vec::new();
    }
    let resp = match client
        .get("https://www.theaudiodb.com/api/v1/json/2/searchtrack.php")
        .query(&[("s", artist), ("t", title)])
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };

    let json: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    let Some(arr) = json.get("track").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    arr.iter()
        .take(4)
        .filter_map(|item| {
            let t = item.get("strTrack")?.as_str()?.trim().to_string();
            let a = item.get("strArtist")?.as_str()?.trim().to_string();
            let al = item
                .get("strAlbum")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let genre = item
                .get("strGenre")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let track_number = item
                .get("intTrackNumber")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<u32>().ok());
            let cover_url = item
                .get("strTrackThumb")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            Some(MetadataCandidate {
                provider: "TheAudioDB".to_string(),
                title: t,
                artist: a.clone(),
                album: al,
                album_artist: Some(a),
                genre,
                year: None,
                track_number,
                cover_url,
                lyrics: None,
            })
        })
        .collect()
}

async fn search_lrclib(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Vec<MetadataCandidate> {
    let resp = match client
        .get("https://lrclib.net/api/search")
        .query(&[("track_name", title), ("artist_name", artist)])
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };

    let json: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    let Some(arr) = json.as_array() else {
        return Vec::new();
    };

    arr.iter()
        .take(4)
        .filter_map(|item| {
            let t = item.get("trackName")?.as_str()?.trim().to_string();
            let a = item.get("artistName")?.as_str()?.trim().to_string();
            let al = item
                .get("albumName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let lyrics = item
                .get("syncedLyrics")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    item.get("plainLyrics")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.trim().is_empty())
                })
                .map(|s| s.to_string());

            Some(MetadataCandidate {
                provider: "LRCLIB".to_string(),
                title: t,
                artist: a.clone(),
                album: al,
                album_artist: Some(a),
                genre: None,
                year: None,
                track_number: None,
                cover_url: None,
                lyrics,
            })
        })
        .collect()
}

/// Writes updated tags, optional embedded lyrics, and optional front cover art natively via `lofty`.
pub async fn write_track_tags(
    track: &Track,
    update: &TrackTagUpdate,
    art_cache_dir: &Path,
) -> Result<Track, String> {
    let path = Path::new(&track.file_path);
    if !path.exists() {
        return Err("Local audio file not found on disk.".to_string());
    }

    // Fetch cover image bytes if requested (either local file or remote HTTPS URL)
    let cover_bytes: Option<(Vec<u8>, MimeType)> = if let Some(local_img) =
        update.cover_file_path.as_deref().filter(|s| !s.trim().is_empty())
    {
        let bytes = fs::read(local_img).map_err(|e| format!("Failed reading cover image: {e}"))?;
        let mime = detect_image_mime(&bytes);
        Some((bytes, mime))
    } else if let Some(url) = update.cover_url.as_deref().filter(|s| !s.trim().is_empty()) {
        let client = build_client()?;
        let resp = client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("Failed downloading cover art: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Cover art URL returned HTTP {}", resp.status()));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Failed reading cover art response: {e}"))?
            .to_vec();
        if bytes.is_empty() {
            None
        } else {
            let mime = detect_image_mime(&bytes);
            Some((bytes, mime))
        }
    } else {
        None
    };

    let mut tagged = Probe::open(path)
        .map_err(|e| format!("Cannot open audio file: {e}"))?
        .read()
        .map_err(|e| format!("Cannot read audio tags: {e}"))?;

    let tag_type = tagged.primary_tag_type();
    if tagged.primary_tag_mut().is_none() {
        tagged.insert_tag(Tag::new(tag_type));
    }

    let tag = tagged
        .primary_tag_mut()
        .ok_or_else(|| "This audio format does not support writable tags.".to_string())?;

    if !update.title.trim().is_empty() {
        tag.set_title(update.title.trim().to_string());
    }
    if !update.artist.trim().is_empty() {
        tag.set_artist(update.artist.trim().to_string());
    }
    if !update.album.trim().is_empty() {
        tag.set_album(update.album.trim().to_string());
    }

    match update.album_artist.as_deref().map(str::trim) {
        Some(aa) if !aa.is_empty() => {
            tag.insert_text(ItemKey::AlbumArtist, aa.to_string());
        }
        _ => {
            tag.remove_key(&ItemKey::AlbumArtist);
        }
    }

    match update.genre.as_deref().map(str::trim) {
        Some(g) if !g.is_empty() => {
            tag.set_genre(g.to_string());
        }
        _ => {
            tag.remove_genre();
        }
    }

    match update.year {
        Some(y) if y > 0 => tag.set_year(y),
        _ => tag.remove_year(),
    }

    match update.track_number {
        Some(n) if n > 0 => tag.set_track(n),
        _ => tag.remove_track(),
    }

    if let Some(lyr) = update.lyrics.as_deref() {
        let trimmed = lyr.trim();
        if trimmed.is_empty() {
            tag.remove_key(&ItemKey::Lyrics);
        } else {
            tag.insert_text(ItemKey::Lyrics, trimmed.to_string());
        }
    }

    if let Some((bytes, mime)) = cover_bytes {
        tag.remove_picture_type(PictureType::CoverFront);
        tag.push_picture(Picture::new_unchecked(
            PictureType::CoverFront,
            Some(mime),
            None,
            bytes,
        ));
    }

    tagged
        .save_to_path(path, WriteOptions::default())
        .map_err(|e| format!("Failed writing tags to file: {e}"))?;

    read_track_metadata(path, track.id.clone(), art_cache_dir)
        .ok_or_else(|| "Tags were saved, but re-reading the file failed.".to_string())
}

fn detect_image_mime(bytes: &[u8]) -> MimeType {
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        MimeType::Png
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        MimeType::Unknown("image/webp".to_string())
    } else {
        MimeType::Jpeg
    }
}
