use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::library::is_supported_audio_file;
use crate::models::Track;
use crate::phone::{parse_http_url, PairedPhoneConfig};

const TRANSFER_CHUNK_BYTES: usize = 128 * 1024;
const PROGRESS_EMIT_INTERVAL_MS: u64 = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferDirection {
    PcToPhone,
    PhoneToPc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferStatus {
    Queued,
    Transferring,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferJob {
    pub id: String,
    pub direction: TransferDirection,
    pub title: String,
    pub subtitle: String,
    pub file_name: String,
    pub destination: String,
    pub bytes_transferred: u64,
    pub total_bytes: u64,
    pub status: TransferStatus,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TransferSnapshot {
    pub jobs: Vec<TransferJob>,
    pub active_count: usize,
    pub completed_count: usize,
    pub failed_count: usize,
}

pub struct TransferManager {
    jobs: Mutex<Vec<TransferJob>>,
    counter: AtomicU64,
}

impl TransferManager {
    pub fn new() -> Self {
        Self {
            jobs: Mutex::new(Vec::new()),
            counter: AtomicU64::new(1),
        }
    }

    pub fn next_id(&self) -> String {
        let n = self.counter.fetch_add(1, Ordering::SeqCst);
        format!("xfer_{n}")
    }

    pub fn add_job(&self, job: TransferJob) {
        let mut g = self.jobs.lock().unwrap();
        g.insert(0, job);
        if g.len() > 150 {
            g.truncate(150);
        }
    }

    pub fn update_job<F: FnOnce(&mut TransferJob)>(&self, id: &str, f: F) {
        let mut g = self.jobs.lock().unwrap();
        if let Some(job) = g.iter_mut().find(|j| j.id == id) {
            f(job);
        }
    }

    pub fn clear_finished(&self) {
        let mut g = self.jobs.lock().unwrap();
        g.retain(|j| matches!(j.status, TransferStatus::Queued | TransferStatus::Transferring));
    }

    pub fn snapshot(&self) -> TransferSnapshot {
        let g = self.jobs.lock().unwrap();
        let mut active = 0;
        let mut completed = 0;
        let mut failed = 0;
        for j in g.iter() {
            match j.status {
                TransferStatus::Queued | TransferStatus::Transferring => active += 1,
                TransferStatus::Completed => completed += 1,
                TransferStatus::Failed => failed += 1,
            }
        }
        TransferSnapshot {
            jobs: g.clone(),
            active_count: active,
            completed_count: completed,
            failed_count: failed,
        }
    }
}

pub struct UploadItem {
    pub local_path: PathBuf,
    pub file_name: String,
    pub relative_dir: String,
    pub title: String,
    pub subtitle: String,
    pub total_bytes: u64,
}

pub fn percent_encode_header(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        let safe = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/' | b' ');
        if safe && b != b' ' {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub fn sanitize_windows_segment(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ');
    if trimmed.is_empty() {
        "Unknown".to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn guess_audio_mime(file_name: &str) -> &'static str {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "m4a" | "alac" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" => "audio/ogg",
        "opus" => "audio/opus",
        "aif" | "aiff" => "audio/aiff",
        _ => "application/octet-stream",
    }
}

fn codec_to_extension(codec: &str) -> &'static str {
    let lower = codec.to_ascii_lowercase();
    if lower.contains("flac") {
        "flac"
    } else if lower.contains("wav") {
        "wav"
    } else if lower.contains("mp3") || lower.contains("mpeg") {
        "mp3"
    } else if lower.contains("alac") || lower.contains("m4a") || lower.contains("aac") {
        "m4a"
    } else if lower.contains("opus") {
        "opus"
    } else if lower.contains("ogg") || lower.contains("vorbis") {
        "ogg"
    } else if lower.contains("aif") {
        "aiff"
    } else {
        "flac"
    }
}

fn normalize_phone_rel_dir(base_sub_dir: &str, extra_sub: Option<&str>) -> String {
    let base = base_sub_dir.trim().replace('\\', "/");
    let base = base.trim_matches('/');
    let root = if base.is_empty() {
        "Music/Noma".to_string()
    } else if base.to_ascii_lowercase().starts_with("music/") || base.eq_ignore_ascii_case("music")
    {
        base.to_string()
    } else {
        format!("Music/{base}")
    };

    match extra_sub {
        Some(sub) if !sub.trim().is_empty() => {
            let clean = sub.trim().replace('\\', "/");
            let clean = clean.trim_matches('/');
            if clean.is_empty() {
                root
            } else {
                format!("{root}/{clean}")
            }
        }
        _ => root,
    }
}

/// Expands a list of local file and/or folder paths into uploadable audio items,
/// preserving folder hierarchy inside `base_relative_dir`.
pub fn collect_upload_items_from_paths(paths: &[String], base_relative_dir: &str) -> Vec<UploadItem> {
    let mut items = Vec::new();
    for raw in paths {
        let p = PathBuf::from(raw);
        if !p.exists() {
            continue;
        }
        if p.is_file() {
            if !is_supported_audio_file(&p) {
                continue;
            }
            let total_bytes = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let file_name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("track.flac")
                .to_string();
            let title = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&file_name)
                .to_string();
            let parent_name = p
                .parent()
                .and_then(|par| par.file_name())
                .and_then(|s| s.to_str())
                .unwrap_or("Local File")
                .to_string();
            items.push(UploadItem {
                local_path: p,
                file_name,
                relative_dir: normalize_phone_rel_dir(base_relative_dir, None),
                title,
                subtitle: parent_name,
                total_bytes,
            });
        } else if p.is_dir() {
            let root_folder_name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("Folder")
                .to_string();
            for entry in WalkDir::new(&p)
                .follow_links(false)
                .into_iter()
                .filter_map(Result::ok)
            {
                if !entry.file_type().is_file() {
                    continue;
                }
                let fp = entry.path();
                if !is_supported_audio_file(fp) {
                    continue;
                }
                let total_bytes = fs::metadata(fp).map(|m| m.len()).unwrap_or(0);
                let file_name = fp
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("track.flac")
                    .to_string();
                let title = fp
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&file_name)
                    .to_string();

                // Preserve folder name + any nested subfolders
                let rel_parent = fp
                    .parent()
                    .and_then(|par| par.strip_prefix(&p).ok())
                    .map(|rel| rel.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default();
                let sub = if rel_parent.is_empty() {
                    root_folder_name.clone()
                } else {
                    format!("{root_folder_name}/{rel_parent}")
                };

                items.push(UploadItem {
                    local_path: fp.to_path_buf(),
                    file_name,
                    relative_dir: normalize_phone_rel_dir(base_relative_dir, Some(&sub)),
                    title,
                    subtitle: sub,
                    total_bytes,
                });
            }
        }
    }
    items
}

pub fn collect_upload_items_from_tracks(
    tracks: &[Track],
    base_relative_dir: &str,
    preserve_album_folders: bool,
) -> Vec<UploadItem> {
    let mut items = Vec::new();
    for t in tracks {
        let p = PathBuf::from(&t.file_path);
        if !p.exists() || !p.is_file() {
            continue;
        }
        let total_bytes = fs::metadata(&p).map(|m| m.len()).unwrap_or(t.size_bytes);
        let file_name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("track.flac")
            .to_string();
        let extra = if preserve_album_folders {
            let artist_seg = sanitize_windows_segment(t.album_artist.as_deref().unwrap_or(&t.artist));
            let album_seg = sanitize_windows_segment(&t.album);
            Some(format!("{artist_seg}/{album_seg}"))
        } else {
            None
        };
        items.push(UploadItem {
            local_path: p,
            file_name,
            relative_dir: normalize_phone_rel_dir(base_relative_dir, extra.as_deref()),
            title: t.title.clone(),
            subtitle: format!("{} · {}", t.artist, t.album),
            total_bytes,
        });
    }
    items
}

/// Streams a local file to `POST /api/upload` on the paired Android phone in 128 KB chunks.
pub fn upload_file_streaming<F>(
    paired: &PairedPhoneConfig,
    item: &UploadItem,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64),
{
    let mut file =
        File::open(&item.local_path).map_err(|e| format!("Cannot open {}: {e}", item.file_name))?;
    let total_bytes = file
        .metadata()
        .map(|m| m.len())
        .unwrap_or(item.total_bytes);
    if total_bytes == 0 {
        return Err("File is empty".to_string());
    }

    let base = parse_http_url(&paired.base_url)?;
    let addr_str = format!("{}:{}", base.host, base.port);
    let socket_addr: SocketAddr = addr_str
        .parse()
        .or_else(|_| {
            std::net::ToSocketAddrs::to_socket_addrs(&addr_str.as_str())
                .map_err(|e| e.to_string())?
                .next()
                .ok_or_else(|| format!("Could not resolve {addr_str}"))
        })
        .map_err(|e| format!("Invalid phone address {addr_str}: {e}"))?;

    let mut stream = TcpStream::connect_timeout(&socket_addr, Duration::from_secs(5))
        .map_err(|e| format!("Cannot connect to phone: {e}"))?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));

    let mime = guess_audio_mime(&item.file_name);
    let enc_file = percent_encode_header(&item.file_name);
    let enc_rel = percent_encode_header(&item.relative_dir);

    let header = format!(
        "POST /api/upload HTTP/1.1\r\n\
         Host: {}:{}\r\n\
         Authorization: Bearer {}\r\n\
         X-Filename: {}\r\n\
         X-Relative-Path: {}\r\n\
         Content-Type: {}\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n",
        base.host, base.port, paired.token, enc_file, enc_rel, mime, total_bytes
    );

    stream
        .write_all(header.as_bytes())
        .map_err(|e| format!("Failed sending upload headers: {e}"))?;

    let mut buf = vec![0u8; TRANSFER_CHUNK_BYTES];
    let mut sent: u64 = 0;
    let mut last_emit = Instant::now();

    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed reading local file: {e}"))?;
        if n == 0 {
            break;
        }
        stream
            .write_all(&buf[..n])
            .map_err(|e| format!("Upload interrupted: {e}"))?;
        sent += n as u64;
        if last_emit.elapsed() >= Duration::from_millis(PROGRESS_EMIT_INTERVAL_MS)
            || sent >= total_bytes
        {
            on_progress(sent, total_bytes);
            last_emit = Instant::now();
        }
    }
    let _ = stream.flush();

    // Read HTTP status line from Android server
    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    reader
        .read_line(&mut status_line)
        .map_err(|e| format!("No response from phone after upload: {e}"))?;
    let parts: Vec<&str> = status_line.trim().splitn(3, ' ').collect();
    let status_code = parts
        .get(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);

    // Drain headers & body for error message if non-2xx
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).unwrap_or(0);
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
    }

    if (200..300).contains(&status_code) {
        on_progress(total_bytes, total_bytes);
        Ok(())
    } else {
        let mut body = String::new();
        let _ = reader.read_to_string(&mut body);
        Err(format!("Phone rejected upload (HTTP {status_code}): {}", body.trim()))
    }
}

/// Downloads a track from `GET /api/download/{songId}` on the paired Android phone in 128 KB chunks.
pub fn download_phone_track_streaming<F>(
    paired: &PairedPhoneConfig,
    track: &Track,
    dest_dir: &Path,
    organize_by_album: bool,
    mut on_progress: F,
) -> Result<PathBuf, String>
where
    F: FnMut(u64, u64),
{
    let song_id = track
        .phone_song_id
        .ok_or_else(|| "Track is not a phone track".to_string())?;

    let base = parse_http_url(&paired.base_url)?;
    let addr_str = format!("{}:{}", base.host, base.port);
    let socket_addr: SocketAddr = addr_str
        .parse()
        .or_else(|_| {
            std::net::ToSocketAddrs::to_socket_addrs(&addr_str.as_str())
                .map_err(|e| e.to_string())?
                .next()
                .ok_or_else(|| format!("Could not resolve {addr_str}"))
        })
        .map_err(|e| format!("Invalid phone address {addr_str}: {e}"))?;

    let mut stream = TcpStream::connect_timeout(&socket_addr, Duration::from_secs(5))
        .map_err(|e| format!("Cannot connect to phone: {e}"))?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

    let req = format!(
        "GET /api/download/{song_id} HTTP/1.1\r\n\
         Host: {}:{}\r\n\
         Authorization: Bearer {}\r\n\
         Connection: close\r\n\r\n",
        base.host, base.port, paired.token
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("Failed sending download request: {e}"))?;
    let _ = stream.flush();

    let mut reader = BufReader::with_capacity(TRANSFER_CHUNK_BYTES, stream);
    let mut status_line = String::new();
    reader
        .read_line(&mut status_line)
        .map_err(|e| format!("Failed reading download response: {e}"))?;
    let parts: Vec<&str> = status_line.trim().splitn(3, ' ').collect();
    let status_code = parts
        .get(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);

    let mut content_length: u64 = track.size_bytes;
    let mut header_filename: Option<String> = None;

    loop {
        let mut line = String::new();
        let n = reader
            .read_line(&mut line)
            .map_err(|e| format!("Header read error: {e}"))?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "content-length" {
                if let Ok(len) = val.parse::<u64>() {
                    content_length = len;
                }
            } else if key == "content-disposition" {
                if let Some(idx) = val.find("filename=") {
                    let raw = val[idx + 9..].trim().trim_matches('"');
                    if !raw.is_empty() {
                        header_filename = Some(raw.to_string());
                    }
                }
            }
        }
    }

    if !(200..300).contains(&status_code) {
        return Err(format!("Phone returned HTTP {status_code} for download"));
    }

    // Build target directory and filename
    let target_dir = if organize_by_album {
        let artist_seg =
            sanitize_windows_segment(track.album_artist.as_deref().unwrap_or(&track.artist));
        let album_seg = sanitize_windows_segment(&track.album);
        dest_dir.join(artist_seg).join(album_seg)
    } else {
        dest_dir.to_path_buf()
    };

    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Cannot create folder {}: {e}", target_dir.display()))?;

    let final_name = if let Some(hname) = header_filename {
        sanitize_windows_segment(&hname)
    } else {
        let ext = codec_to_extension(&track.codec);
        let prefix = track
            .track_number
            .map(|n| format!("{:02} - ", n))
            .unwrap_or_default();
        format!("{}{}.{}", prefix, sanitize_windows_segment(&track.title), ext)
    };

    let final_path = target_dir.join(&final_name);
    let part_path = target_dir.join(format!("{final_name}.nomapart"));

    let mut out_file =
        File::create(&part_path).map_err(|e| format!("Cannot create destination file: {e}"))?;

    let mut buf = vec![0u8; TRANSFER_CHUNK_BYTES];
    let mut received: u64 = 0;
    let mut last_emit = Instant::now();

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Download interrupted: {e}"))?;
        if n == 0 {
            break;
        }
        out_file
            .write_all(&buf[..n])
            .map_err(|e| format!("Disk write error: {e}"))?;
        received += n as u64;
        if last_emit.elapsed() >= Duration::from_millis(PROGRESS_EMIT_INTERVAL_MS) {
            on_progress(received, content_length.max(received));
            last_emit = Instant::now();
        }
    }

    out_file
        .flush()
        .map_err(|e| format!("Disk flush error: {e}"))?;
    drop(out_file);

    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&part_path, &final_path)
        .map_err(|e| format!("Failed finalizing downloaded file: {e}"))?;

    on_progress(received, content_length.max(received));
    Ok(final_path)
}
