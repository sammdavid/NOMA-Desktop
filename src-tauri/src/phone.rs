use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream, UdpSocket};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use symphonia::core::io::MediaSource;

use crate::models::{Playlist, Track, TrackSource};

pub const DEFAULT_COMPANION_PORT: u16 = 8765;
const INITIAL_PRIME_BYTES: u64 = 256 * 1024; // Start playback as soon as 256 KB arrives (~30-80ms)
const STREAM_READ_CHUNK: usize = 128 * 1024; // Match Android server's 128 KB chunks
const RANGE_FETCH_WINDOW: u64 = 512 * 1024; // 512 KB HTTP 206 window on unbuffered far seeks
const MAX_CACHED_TRACKS_IN_RAM: usize = 3; // Current + Next + Previous (~90 MB max for FLACs)

// ── Companion Wire Models ────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredPhone {
    pub device_name: String,
    pub host: String,
    pub port: u16,
    pub base_url: String,
    pub connection_kind: String, // "usb" | "wifi"
    pub noma_version: String,
    pub protocol_version: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedPhoneConfig {
    pub device_name: String,
    pub base_url: String,
    pub token: String,
    pub connection_kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PhoneConnectionStatus {
    pub connected: bool,
    pub paired: bool,
    pub device_name: Option<String>,
    pub base_url: Option<String>,
    pub connection_kind: Option<String>,
    pub track_count: usize,
    pub playlist_count: usize,
    pub ram_cached_tracks: usize,
    pub ram_cached_bytes: u64,
    pub last_error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HealthWire {
    service: String,
    #[serde(default = "default_proto")]
    protocol_version: u32,
    #[serde(default)]
    device_name: String,
    #[serde(default)]
    noma_version: String,
    #[serde(default = "default_port")]
    port: u16,
}

fn default_proto() -> u32 {
    1
}
fn default_port() -> u16 {
    DEFAULT_COMPANION_PORT
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairResponseWire {
    token: String,
    #[serde(default)]
    device_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionInfoWire {
    pub device_name: String,
    #[allow(dead_code)]
    pub noma_version: String,
    #[allow(dead_code)]
    pub track_count: usize,
    #[allow(dead_code)]
    pub playlist_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanionSongWire {
    id: i64,
    title: String,
    artist: String,
    album: String,
    duration: u64,
    codec: Option<String>,
    bitrate: Option<u32>,
    genre: Option<String>,
    #[allow(dead_code)]
    display_name: Option<String>,
    year: Option<u32>,
    size_bytes: Option<u64>,
    track_number: Option<u32>,
    album_artist: Option<String>,
    #[serde(default)]
    has_art: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanionPlaylistWire {
    id: String,
    name: String,
    #[serde(default)]
    has_custom_cover: bool,
    #[serde(default)]
    song_ids: Vec<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanionLibraryWire {
    #[serde(default)]
    songs: Vec<CompanionSongWire>,
    #[serde(default)]
    playlists: Vec<CompanionPlaylistWire>,
    #[serde(default)]
    favorite_song_ids: Vec<i64>,
}

pub struct FetchedPhoneLibrary {
    pub tracks: Vec<Track>,
    pub playlists: Vec<Playlist>,
    pub favorite_ids: Vec<String>,
}

// ── Minimal, Zero-Dependency Local HTTP/1.1 Client ───────────────────────────

#[derive(Debug, Clone)]
pub struct ParsedHttpUrl {
    pub host: String,
    pub port: u16,
    #[allow(dead_code)]
    pub path_and_query: String,
}

pub fn parse_http_url(raw: &str) -> Result<ParsedHttpUrl, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let without_scheme = if let Some(rest) = trimmed.strip_prefix("http://") {
        rest
    } else if trimmed.starts_with("https://") {
        return Err("Only plain local HTTP is used by Noma Companion".to_string());
    } else {
        trimmed
    };

    let (authority, path_part) = match without_scheme.find('/') {
        Some(idx) => (&without_scheme[..idx], &without_scheme[idx..]),
        None => (without_scheme, ""),
    };

    if authority.is_empty() {
        return Err("Missing host".to_string());
    }

    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) => {
            let parsed_port = p
                .parse::<u16>()
                .map_err(|_| format!("Invalid port: {p}"))?;
            (h.to_string(), parsed_port)
        }
        None => (authority.to_string(), DEFAULT_COMPANION_PORT),
    };

    if host.is_empty() {
        return Err("Empty host".to_string());
    }

    let path_and_query = if path_part.is_empty() {
        "/".to_string()
    } else {
        path_part.to_string()
    };

    Ok(ParsedHttpUrl {
        host,
        port,
        path_and_query,
    })
}

pub fn normalize_base_url(raw: &str) -> Result<String, String> {
    let parsed = parse_http_url(raw)?;
    Ok(format!("http://{}:{}", parsed.host, parsed.port))
}

struct HttpResponseHead {
    status_code: u16,
    headers: HashMap<String, String>,
}

fn open_http_request(
    base_url: &str,
    method: &str,
    path: &str,
    extra_headers: &[(&str, &str)],
    body: Option<&[u8]>,
    connect_timeout: Duration,
    read_timeout: Duration,
) -> Result<(HttpResponseHead, BufReader<TcpStream>), String> {
    let base = parse_http_url(base_url)?;
    let addr_str = format!("{}:{}", base.host, base.port);
    let socket_addr: SocketAddr = addr_str
        .parse()
        .or_else(|_| {
            std::net::ToSocketAddrs::to_socket_addrs(&addr_str.as_str())
                .map_err(|e| e.to_string())?
                .next()
                .ok_or_else(|| format!("Could not resolve {addr_str}"))
        })
        .map_err(|e| format!("Invalid address {addr_str}: {e}"))?;

    let stream = TcpStream::connect_timeout(&socket_addr, connect_timeout)
        .map_err(|e| format!("Connection failed ({addr_str}): {e}"))?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(read_timeout));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(6)));

    let mut req = String::with_capacity(256);
    req.push_str(&format!("{method} {path} HTTP/1.1\r\n"));
    req.push_str(&format!("Host: {}:{}\r\n", base.host, base.port));
    req.push_str("Connection: close\r\n");
    if let Some(b) = body {
        req.push_str(&format!("Content-Length: {}\r\n", b.len()));
    }
    for (k, v) in extra_headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");

    let mut writer = stream
        .try_clone()
        .map_err(|e| format!("Socket clone failed: {e}"))?;
    writer
        .write_all(req.as_bytes())
        .map_err(|e| format!("Failed sending HTTP request: {e}"))?;
    if let Some(b) = body {
        writer
            .write_all(b)
            .map_err(|e| format!("Failed sending HTTP body: {e}"))?;
    }
    let _ = writer.flush();

    let mut reader = BufReader::with_capacity(STREAM_READ_CHUNK, stream);
    let mut status_line = String::new();
    reader
        .read_line(&mut status_line)
        .map_err(|e| format!("Failed reading HTTP status: {e}"))?;
    let parts: Vec<&str> = status_line.trim().splitn(3, ' ').collect();
    if parts.len() < 2 {
        return Err("Malformed HTTP response from phone".to_string());
    }
    let status_code = parts[1]
        .parse::<u16>()
        .map_err(|_| format!("Invalid HTTP status code: {}", parts[1]))?;

    let mut headers = HashMap::new();
    loop {
        let mut line = String::new();
        let n = reader
            .read_line(&mut line)
            .map_err(|e| format!("Header read error: {e}"))?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    Ok((
        HttpResponseHead {
            status_code,
            headers,
        },
        reader,
    ))
}

fn http_json_request(
    base_url: &str,
    method: &str,
    path: &str,
    token: Option<&str>,
    json_body: Option<&str>,
    connect_timeout: Duration,
    read_timeout: Duration,
) -> Result<(u16, String), String> {
    let mut headers: Vec<(&str, String)> = Vec::new();
    if let Some(t) = token {
        headers.push(("Authorization", format!("Bearer {t}")));
    }
    if json_body.is_some() {
        headers.push(("Content-Type", "application/json".to_string()));
    }
    let borrowed: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (*k, v.as_str())).collect();

    let (head, mut reader) = open_http_request(
        base_url,
        method,
        path,
        &borrowed,
        json_body.map(|s| s.as_bytes()),
        connect_timeout,
        read_timeout,
    )?;

    let mut bytes = Vec::new();
    if let Some(len) = head
        .headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
    {
        bytes.resize(len, 0);
        reader
            .read_exact(&mut bytes)
            .map_err(|e| format!("Incomplete JSON body: {e}"))?;
    } else {
        reader
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Body read failed: {e}"))?;
    }

    let text = String::from_utf8_lossy(&bytes).to_string();
    Ok((head.status_code, text))
}

// ── Phone Companion Protocol Operations ──────────────────────────────────────

pub fn probe_health(
    host: &str,
    port: u16,
    connection_kind: &str,
    timeout: Duration,
) -> Option<DiscoveredPhone> {
    let base_url = format!("http://{host}:{port}");
    let (code, body) =
        http_json_request(&base_url, "GET", "/api/health", None, None, timeout, timeout).ok()?;
    if code != 200 {
        return None;
    }
    let parsed: HealthWire = serde_json::from_str(&body).ok()?;
    if parsed.service != "noma-companion" {
        return None;
    }
    Some(DiscoveredPhone {
        device_name: if parsed.device_name.is_empty() {
            "Android Phone".to_string()
        } else {
            parsed.device_name
        },
        host: host.to_string(),
        port: parsed.port.max(1),
        base_url,
        connection_kind: connection_kind.to_string(),
        noma_version: if parsed.noma_version.is_empty() {
            "1.0".to_string()
        } else {
            parsed.noma_version
        },
        protocol_version: parsed.protocol_version,
    })
}

pub fn pair_with_companion(
    raw_base_url: &str,
    pin: &str,
    client_name: &str,
) -> Result<PairedPhoneConfig, String> {
    let base_url = normalize_base_url(raw_base_url)?;
    let parsed_url = parse_http_url(&base_url)?;
    let clean_pin: String = pin.chars().filter(|c| c.is_ascii_digit()).collect();
    if clean_pin.len() != 6 {
        return Err("Pairing PIN must be 6 digits".to_string());
    }

    let payload = serde_json::json!({
        "pin": clean_pin,
        "clientName": client_name,
    })
    .to_string();

    let (code, body) = http_json_request(
        &base_url,
        "POST",
        "/api/pair",
        None,
        Some(&payload),
        Duration::from_secs(4),
        Duration::from_secs(6),
    )?;

    if code == 403 {
        return Err("Incorrect pairing PIN. Check the 6-digit PIN in Noma → Profile → PC Connect.".to_string());
    }
    if code == 429 {
        return Err("Too many failed PIN attempts. Wait 60s or tap 'New PIN' on your phone.".to_string());
    }
    if code != 200 {
        return Err(format!("Pairing failed (HTTP {code}): {body}"));
    }

    let resp: PairResponseWire =
        serde_json::from_str(&body).map_err(|e| format!("Invalid pair response: {e}"))?;

    let kind = if parsed_url.host == "127.0.0.1" || parsed_url.host == "localhost" {
        "usb"
    } else {
        "wifi"
    };

    Ok(PairedPhoneConfig {
        device_name: if resp.device_name.is_empty() {
            "Android Phone".to_string()
        } else {
            resp.device_name
        },
        base_url,
        token: resp.token,
        connection_kind: kind.to_string(),
    })
}

pub fn fetch_companion_info(paired: &PairedPhoneConfig) -> Result<CompanionInfoWire, String> {
    if paired.connection_kind == "usb" {
        try_setup_adb_forward(DEFAULT_COMPANION_PORT);
    }
    let (code, body) = http_json_request(
        &paired.base_url,
        "GET",
        "/api/info",
        Some(&paired.token),
        None,
        Duration::from_millis(1800),
        Duration::from_secs(5),
    )?;
    if code == 401 {
        return Err("Session expired or disconnected on phone. Please pair again.".to_string());
    }
    if code != 200 {
        return Err(format!("Phone returned HTTP {code}"));
    }
    serde_json::from_str::<CompanionInfoWire>(&body)
        .map_err(|e| format!("Invalid /api/info payload: {e}"))
}

pub fn fetch_companion_library(paired: &PairedPhoneConfig) -> Result<FetchedPhoneLibrary, String> {
    let (code, body) = http_json_request(
        &paired.base_url,
        "GET",
        "/api/library",
        Some(&paired.token),
        None,
        Duration::from_secs(3),
        Duration::from_secs(15),
    )?;
    if code == 401 {
        return Err("Session revoked on phone. Please pair again.".to_string());
    }
    if code != 200 {
        return Err(format!("Failed loading phone library (HTTP {code})"));
    }

    let wire: CompanionLibraryWire =
        serde_json::from_str(&body).map_err(|e| format!("Invalid /api/library JSON: {e}"))?;

    let tracks: Vec<Track> = wire
        .songs
        .into_iter()
        .map(|s| {
            let art_url = if s.has_art {
                Some(format!(
                    "{}/api/art/{}?token={}",
                    paired.base_url, s.id, paired.token
                ))
            } else {
                None
            };
            let codec = s
                .codec
                .unwrap_or_else(|| "AUDIO".to_string())
                .to_ascii_uppercase();
            Track {
                id: format!("phone_{}", s.id),
                title: s.title,
                artist: s.artist,
                album: s.album,
                album_artist: s.album_artist,
                genre: s.genre,
                year: s.year,
                track_number: s.track_number,
                duration_ms: s.duration,
                codec,
                bitrate_kbps: s.bitrate,
                sample_rate_hz: None,
                bit_depth: None,
                size_bytes: s.size_bytes.unwrap_or(0),
                file_path: format!("{}/api/stream/{}", paired.base_url, s.id),
                art_path: art_url,
                source: TrackSource::Phone,
                phone_song_id: Some(s.id),
            }
        })
        .collect();

    let playlists: Vec<Playlist> = wire
        .playlists
        .into_iter()
        .map(|pl| {
            let custom_art = if pl.has_custom_cover {
                Some(format!(
                    "{}/api/playlist-art/{}?token={}",
                    paired.base_url, pl.id, paired.token
                ))
            } else {
                None
            };
            Playlist {
                id: format!("phone_pl_{}", pl.id),
                name: pl.name,
                track_ids: pl.song_ids.into_iter().map(|id| format!("phone_{id}")).collect(),
                created_at: 0,
                source: TrackSource::Phone,
                art_path: custom_art,
            }
        })
        .collect();

    let favorite_ids = wire
        .favorite_song_ids
        .into_iter()
        .map(|id| format!("phone_{id}"))
        .collect();

    Ok(FetchedPhoneLibrary {
        tracks,
        playlists,
        favorite_ids,
    })
}

// ── Bidirectional Remote Handoff & Live Sync (Spotify Connect Style) ─────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCommandWire {
    #[allow(dead_code)]
    pub seq: i64,
    pub action: String,
    #[serde(default)]
    pub song_ids: Vec<i64>,
    #[serde(default)]
    pub start_index: usize,
    #[serde(default)]
    pub position_ms: u64,
    pub shuffle: Option<bool>,
    pub repeat_mode: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePollResponse {
    pub latest_seq: i64,
    #[serde(default)]
    pub is_routing_to_pc: bool,
    pub command: Option<RemoteCommandWire>,
}

pub fn poll_remote_command(
    paired: &PairedPhoneConfig,
    init: bool,
    after_seq: i64,
) -> Result<RemotePollResponse, String> {
    let path = if init {
        "/api/remote/poll?init=1".to_string()
    } else {
        format!("/api/remote/poll?after={after_seq}&timeoutMs=9000")
    };
    let read_timeout = if init {
        Duration::from_secs(4)
    } else {
        Duration::from_secs(14)
    };

    let (code, body) = http_json_request(
        &paired.base_url,
        "GET",
        &path,
        Some(&paired.token),
        None,
        Duration::from_millis(2000),
        read_timeout,
    )?;

    if code == 401 {
        return Err("Unauthorized (401)".to_string());
    }
    if code != 200 {
        return Err(format!("Remote poll HTTP {code}"));
    }

    serde_json::from_str::<RemotePollResponse>(&body)
        .map_err(|e| format!("Invalid remote poll JSON: {e}"))
}

pub fn post_remote_state(
    paired: &PairedPhoneConfig,
    active: bool,
    current_song_id: Option<i64>,
    is_playing: bool,
    position_ms: u64,
    duration_ms: u64,
    shuffle: bool,
    repeat_mode: &str,
) -> Result<(), String> {
    let payload = serde_json::json!({
        "active": active,
        "currentSongId": current_song_id,
        "isPlaying": is_playing,
        "positionMs": position_ms,
        "durationMs": duration_ms,
        "shuffle": shuffle,
        "repeatMode": repeat_mode,
    })
    .to_string();

    let (code, _) = http_json_request(
        &paired.base_url,
        "POST",
        "/api/remote/state",
        Some(&paired.token),
        Some(&payload),
        Duration::from_millis(1500),
        Duration::from_secs(3),
    )?;

    if code != 200 {
        return Err(format!("Remote state HTTP {code}"));
    }
    Ok(())
}

// ── Triple Discovery: USB (adb forward) + mDNS (_noma._tcp.local.) + Subnet ──

pub fn discover_companion_phones() -> Vec<DiscoveredPhone> {
    let mut found: Vec<DiscoveredPhone> = Vec::new();

    // 1. Auto-configure ADB USB port forwarding if a phone is plugged in via USB
    try_setup_adb_forward(DEFAULT_COMPANION_PORT);
    if let Some(usb_phone) = probe_health(
        "127.0.0.1",
        DEFAULT_COMPANION_PORT,
        "usb",
        Duration::from_millis(350),
    ) {
        found.push(usb_phone);
    }

    // 2. Query mDNS multicast (224.0.0.251:5353) for `_noma._tcp.local.`
    let mdns_candidates = query_mdns_candidates(Duration::from_millis(420));
    for (ip, port) in mdns_candidates {
        if let Some(wifi_phone) =
            probe_health(&ip.to_string(), port, "wifi", Duration::from_millis(450))
        {
            if !found.iter().any(|d| d.base_url == wifi_phone.base_url) {
                found.push(wifi_phone);
            }
        }
    }

    // 3. Fast parallel /24 LAN subnet probe on port 8765 (catches routers that drop mDNS multicast)
    if let Some(local_ip) = detect_local_lan_ipv4() {
        let octets = local_ip.octets();
        if octets[0] == 192 || octets[0] == 10 || octets[0] == 172 {
            let subnet_hits = probe_subnet_parallel(octets, DEFAULT_COMPANION_PORT);
            for hit in subnet_hits {
                if !found.iter().any(|d| d.base_url == hit.base_url) {
                    found.push(hit);
                }
            }
        }
    }

    found
}

pub fn try_setup_adb_forward(port: u16) {
    let mut candidates: Vec<PathBuf> = vec![PathBuf::from("adb")];
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        candidates.insert(
            0,
            PathBuf::from(local_app_data)
                .join("Android")
                .join("Sdk")
                .join("platform-tools")
                .join(if cfg!(windows) { "adb.exe" } else { "adb" }),
        );
    }

    for adb_path in candidates {
        let mut cmd = Command::new(&adb_path);
        cmd.args(["forward", &format!("tcp:{port}"), &format!("tcp:{port}")]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        if let Ok(status) = cmd.status() {
            if status.success() {
                break;
            }
        }
    }
}

fn detect_local_lan_ipv4() -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    match sock.local_addr().ok()? {
        SocketAddr::V4(v4) if !v4.ip().is_loopback() => Some(*v4.ip()),
        _ => None,
    }
}

fn probe_subnet_parallel(octets: [u8; 4], port: u16) -> Vec<DiscoveredPhone> {
    let results = Arc::new(Mutex::new(Vec::new()));
    let next_host = Arc::new(AtomicU64::new(1));
    let self_host = octets[3];

    let mut workers = Vec::with_capacity(32);
    for _ in 0..32 {
        let results = Arc::clone(&results);
        let next_host = Arc::clone(&next_host);
        workers.push(thread::spawn(move || loop {
            let h = next_host.fetch_add(1, Ordering::Relaxed);
            if h > 254 {
                break;
            }
            let host_byte = h as u8;
            if host_byte == self_host {
                continue;
            }
            let ip = format!("{}.{}.{}.{}", octets[0], octets[1], octets[2], host_byte);
            let addr = SocketAddr::V4(SocketAddrV4::new(
                Ipv4Addr::new(octets[0], octets[1], octets[2], host_byte),
                port,
            ));
            // Quick 160ms TCP SYN check before attempting HTTP health
            if TcpStream::connect_timeout(&addr, Duration::from_millis(160)).is_ok() {
                if let Some(phone) = probe_health(&ip, port, "wifi", Duration::from_millis(450)) {
                    if let Ok(mut g) = results.lock() {
                        g.push(phone);
                    }
                }
            }
        }));
    }

    for w in workers {
        let _ = w.join();
    }

    results.lock().map(|g| g.clone()).unwrap_or_default()
}

/// Sends an RFC 6762 mDNS PTR query for `_noma._tcp.local.` to `224.0.0.251:5353`
/// and collects `(Ipv4Addr, port)` pairs from responses.
fn query_mdns_candidates(listen_duration: Duration) -> Vec<(Ipv4Addr, u16)> {
    let mut found = Vec::new();
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0") else {
        return found;
    };
    let _ = sock.set_read_timeout(Some(Duration::from_millis(120)));
    if let Some(local_ip) = detect_local_lan_ipv4() {
        let _ = sock.join_multicast_v4(&Ipv4Addr::new(224, 0, 0, 251), &local_ip);
    }

    let packet = build_mdns_ptr_query("_noma._tcp.local");
    let multicast_target = SocketAddrV4::new(Ipv4Addr::new(224, 0, 0, 251), 5353);
    let _ = sock.send_to(&packet, multicast_target);

    let deadline = Instant::now() + listen_duration;
    let mut buf = [0u8; 2048];
    while Instant::now() < deadline {
        match sock.recv_from(&mut buf) {
            Ok((len, src_addr)) => {
                let port = extract_srv_port_from_dns(&buf[..len]).unwrap_or(DEFAULT_COMPANION_PORT);
                if let SocketAddr::V4(v4) = src_addr {
                    let entry = (*v4.ip(), port);
                    if !found.contains(&entry) {
                        found.push(entry);
                    }
                }
            }
            Err(_) => break,
        }
    }
    found
}

pub fn build_mdns_ptr_query(service_name: &str) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(64);
    // DNS Header: ID=0, Flags=0, QDCOUNT=1, AN/NS/AR=0
    pkt.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    for label in service_name.trim_end_matches('.').split('.') {
        let bytes = label.as_bytes();
        pkt.push(bytes.len() as u8);
        pkt.extend_from_slice(bytes);
    }
    pkt.push(0x00); // root label
    pkt.extend_from_slice(&[0x00, 0x0C]); // QTYPE = PTR (12)
    pkt.extend_from_slice(&[0x80, 0x01]); // QCLASS = IN + unicast-response bit (QU)
    pkt
}

fn skip_dns_name(pkt: &[u8], mut offset: usize) -> Option<usize> {
    let mut jumps = 0;
    while offset < pkt.len() && jumps < 32 {
        let len = pkt[offset];
        if len == 0 {
            return Some(offset + 1);
        }
        if (len & 0xC0) == 0xC0 {
            return if offset + 1 < pkt.len() {
                Some(offset + 2)
            } else {
                None
            };
        }
        offset += 1 + (len as usize);
        jumps += 1;
    }
    None
}

fn extract_srv_port_from_dns(pkt: &[u8]) -> Option<u16> {
    if pkt.len() < 12 {
        return None;
    }
    let qdcount = u16::from_be_bytes([pkt[4], pkt[5]]) as usize;
    let ancount = u16::from_be_bytes([pkt[6], pkt[7]]) as usize;
    let nscount = u16::from_be_bytes([pkt[8], pkt[9]]) as usize;
    let arcount = u16::from_be_bytes([pkt[10], pkt[11]]) as usize;

    let mut pos = 12;
    for _ in 0..qdcount {
        pos = skip_dns_name(pkt, pos)?;
        pos += 4;
        if pos > pkt.len() {
            return None;
        }
    }

    let total_rr = ancount + nscount + arcount;
    for _ in 0..total_rr {
        pos = skip_dns_name(pkt, pos)?;
        if pos + 10 > pkt.len() {
            return None;
        }
        let rtype = u16::from_be_bytes([pkt[pos], pkt[pos + 1]]);
        let rdlen = u16::from_be_bytes([pkt[pos + 8], pkt[pos + 9]]) as usize;
        pos += 10;
        if pos + rdlen > pkt.len() {
            return None;
        }
        // SRV record type == 33: priority(2), weight(2), port(2), target(...)
        if rtype == 33 && rdlen >= 6 {
            let port = u16::from_be_bytes([pkt[pos + 4], pkt[pos + 5]]);
            if port > 0 {
                return Some(port);
            }
        }
        pos += rdlen;
    }
    None
}

// ── Zero-Buffer Full-Track RAM Read-Ahead + HTTP 206 Range Fallback ──────────

struct RamBufferInner {
    data: Vec<u8>,
    intervals: Vec<(u64, u64)>, // Sorted, merged half-open byte intervals `[start, end)`
    linear_cursor: u64,
    completed: bool,
    failed_error: Option<String>,
}

impl RamBufferInner {
    fn add_interval(&mut self, start: u64, end: u64) {
        if end <= start {
            return;
        }
        self.intervals.push((start, end));
        self.intervals.sort_by_key(|&(s, _)| s);
        let mut merged: Vec<(u64, u64)> = Vec::with_capacity(self.intervals.len());
        for (s, e) in self.intervals.drain(..) {
            if let Some(last) = merged.last_mut() {
                if s <= last.1 {
                    last.1 = last.1.max(e);
                    continue;
                }
            }
            merged.push((s, e));
        }
        self.intervals = merged;
    }

    fn contiguous_available_from(&self, pos: u64) -> u64 {
        for &(s, e) in &self.intervals {
            if pos >= s && pos < e {
                return e - pos;
            }
        }
        0
    }

    fn total_buffered_bytes(&self) -> u64 {
        self.intervals.iter().map(|&(s, e)| e.saturating_sub(s)).sum()
    }
}

pub struct RamTrackBuffer {
    pub track_id: String,
    pub song_id: i64,
    pub total_len: u64,
    base_url: String,
    token: String,
    inner: Mutex<RamBufferInner>,
    cvar: Condvar,
    cancelled: AtomicBool,
}

impl RamTrackBuffer {
    pub fn spawn_download(
        track_id: String,
        song_id: i64,
        base_url: String,
        token: String,
    ) -> Result<Arc<Self>, String> {
        let auth_val = format!("Bearer {token}");
        let path = format!("/api/stream/{song_id}");
        let (head, mut reader) = open_http_request(
            &base_url,
            "GET",
            &path,
            &[("Authorization", auth_val.as_str())],
            None,
            Duration::from_secs(4),
            Duration::from_secs(15),
        )?;

        if head.status_code == 401 {
            return Err("Phone session unauthorized (401)".to_string());
        }
        if head.status_code != 200 && head.status_code != 206 {
            return Err(format!("Stream open failed (HTTP {})", head.status_code));
        }

        let total_len = head
            .headers
            .get("content-length")
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&n| n > 0)
            .ok_or_else(|| "Missing Content-Length on phone audio stream".to_string())?;

        // Cap single-track RAM buffer at 512 MB for safety
        if total_len > 512 * 1024 * 1024 {
            return Err("Audio track exceeds 512 MB RAM safety cap".to_string());
        }

        let buf_arc = Arc::new(Self {
            track_id,
            song_id,
            total_len,
            base_url,
            token,
            inner: Mutex::new(RamBufferInner {
                data: vec![0u8; total_len as usize],
                intervals: Vec::new(),
                linear_cursor: 0,
                completed: false,
                failed_error: None,
            }),
            cvar: Condvar::new(),
            cancelled: AtomicBool::new(false),
        });

        let worker_ref = Arc::clone(&buf_arc);
        thread::Builder::new()
            .name(format!("noma-ram-buf-{song_id}"))
            .spawn(move || {
                let mut temp = vec![0u8; STREAM_READ_CHUNK];
                let mut cursor: u64 = 0;

                while !worker_ref.cancelled.load(Ordering::Relaxed) && cursor < total_len {
                    match reader.read(&mut temp) {
                        Ok(0) => break,
                        Ok(n) => {
                            let end = (cursor + n as u64).min(total_len);
                            let slice_len = (end - cursor) as usize;
                            if let Ok(mut g) = worker_ref.inner.lock() {
                                let start_idx = cursor as usize;
                                g.data[start_idx..start_idx + slice_len]
                                    .copy_from_slice(&temp[..slice_len]);
                                g.add_interval(cursor, end);
                                g.linear_cursor = end;
                                if g.contiguous_available_from(0) >= total_len {
                                    g.completed = true;
                                }
                            }
                            cursor = end;
                            worker_ref.cvar.notify_all();
                        }
                        Err(e) => {
                            if let Ok(mut g) = worker_ref.inner.lock() {
                                g.failed_error = Some(e.to_string());
                            }
                            worker_ref.cvar.notify_all();
                            break;
                        }
                    }
                }

                if let Ok(mut g) = worker_ref.inner.lock() {
                    if g.contiguous_available_from(0) >= total_len {
                        g.completed = true;
                    }
                }
                worker_ref.cvar.notify_all();
            })
            .map_err(|e| format!("Failed spawning RAM buffer worker: {e}"))?;

        Ok(buf_arc)
    }

    pub fn wait_for_initial_prime(&self) -> Result<(), String> {
        let target = INITIAL_PRIME_BYTES.min(self.total_len);
        let mut g = self.inner.lock().map_err(|_| "Mutex poisoned".to_string())?;
        let deadline = Instant::now() + Duration::from_secs(8);
        while g.contiguous_available_from(0) < target && !g.completed {
            if let Some(err) = &g.failed_error {
                return Err(format!("Stream interrupted during initial buffer: {err}"));
            }
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let (next_g, _) = self
                .cvar
                .wait_timeout(g, deadline - now)
                .map_err(|_| "Condvar wait failed".to_string())?;
            g = next_g;
        }
        Ok(())
    }

    pub fn progress_fraction(&self) -> f32 {
        if self.total_len == 0 {
            return 1.0;
        }
        if let Ok(g) = self.inner.lock() {
            if g.completed {
                1.0
            } else {
                (g.total_buffered_bytes() as f64 / self.total_len as f64).clamp(0.0, 1.0) as f32
            }
        } else {
            0.0
        }
    }

    pub fn is_completed(&self) -> bool {
        self.inner.lock().map(|g| g.completed).unwrap_or(false)
    }

    pub fn buffered_bytes(&self) -> u64 {
        self.inner
            .lock()
            .map(|g| g.total_buffered_bytes())
            .unwrap_or(0)
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
        self.cvar.notify_all();
    }

    /// Fetches an arbitrary byte slice via `HTTP 206 Partial Content` (`Range: bytes=start-end`)
    /// when the user scrubs far ahead of the linear read-ahead cursor!
    fn fetch_range_slice(&self, start: u64, end_inclusive: u64) -> Result<(), String> {
        let auth_val = format!("Bearer {}", self.token);
        let range_val = format!("bytes={start}-{end_inclusive}");
        let path = format!("/api/stream/{}", self.song_id);

        let (head, mut reader) = open_http_request(
            &self.base_url,
            "GET",
            &path,
            &[
                ("Authorization", auth_val.as_str()),
                ("Range", range_val.as_str()),
            ],
            None,
            Duration::from_secs(3),
            Duration::from_secs(8),
        )?;

        if head.status_code != 206 && head.status_code != 200 {
            return Err(format!("Range request failed (HTTP {})", head.status_code));
        }

        let expected = if head.status_code == 206 {
            (end_inclusive - start + 1) as usize
        } else {
            return Err("Server did not return 206 for Range".to_string());
        };

        let mut buf = vec![0u8; expected];
        reader
            .read_exact(&mut buf)
            .map_err(|e| format!("Range read failed: {e}"))?;

        if let Ok(mut g) = self.inner.lock() {
            let s = start as usize;
            g.data[s..s + expected].copy_from_slice(&buf);
            g.add_interval(start, end_inclusive + 1);
            if g.contiguous_available_from(0) >= self.total_len {
                g.completed = true;
            }
        }
        self.cvar.notify_all();
        Ok(())
    }
}

/// Implements `symphonia::core::io::MediaSource` (`Read + Seek + Send + Sync`) directly
/// over a shared [RamTrackBuffer].
pub struct RamStreamMediaSource {
    buffer: Arc<RamTrackBuffer>,
    pos: u64,
}

impl RamStreamMediaSource {
    pub fn new(buffer: Arc<RamTrackBuffer>) -> Self {
        Self { buffer, pos: 0 }
    }
}

impl Read for RamStreamMediaSource {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.pos >= self.buffer.total_len || out.is_empty() {
            return Ok(0);
        }

        loop {
            if self.buffer.cancelled.load(Ordering::Relaxed) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "RAM stream cancelled",
                ));
            }

            let need_range_fetch = {
                let g = self.buffer.inner.lock().map_err(|_| {
                    std::io::Error::new(std::io::ErrorKind::Other, "RAM buffer mutex poisoned")
                })?;

                let avail = g.contiguous_available_from(self.pos);
                if avail > 0 {
                    let to_copy = out.len().min(avail as usize);
                    let s = self.pos as usize;
                    out[..to_copy].copy_from_slice(&g.data[s..s + to_copy]);
                    self.pos += to_copy as u64;
                    return Ok(to_copy);
                }

                if g.completed {
                    return Ok(0);
                }

                // If cursor jumped > 384 KB ahead of the linear download stream, fire HTTP 206 Range!
                if self.pos > g.linear_cursor + 384 * 1024 {
                    true
                } else {
                    if let Some(err) = &g.failed_error {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::BrokenPipe,
                            err.clone(),
                        ));
                    }
                    let _ = self.buffer.cvar.wait_timeout(g, Duration::from_millis(80));
                    false
                }
            };

            if need_range_fetch {
                let end_incl = (self.pos + RANGE_FETCH_WINDOW - 1).min(self.buffer.total_len - 1);
                if let Err(e) = self.buffer.fetch_range_slice(self.pos, end_incl) {
                    return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, e));
                }
            }
        }
    }
}

impl Seek for RamStreamMediaSource {
    fn seek(&mut self, style: SeekFrom) -> std::io::Result<u64> {
        let target: i128 = match style {
            SeekFrom::Start(offset) => offset as i128,
            SeekFrom::Current(delta) => self.pos as i128 + delta as i128,
            SeekFrom::End(delta) => self.buffer.total_len as i128 + delta as i128,
        };
        if target < 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Negative seek position",
            ));
        }
        self.pos = (target as u64).min(self.buffer.total_len);
        Ok(self.pos)
    }
}

impl MediaSource for RamStreamMediaSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        Some(self.buffer.total_len)
    }
}

// ── Bounded LRU RAM Buffer Pool (Active + Next Pre-Buffer + Previous) ────────

pub struct RamBufferPool {
    entries: Mutex<VecDeque<Arc<RamTrackBuffer>>>,
}

impl RamBufferPool {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(VecDeque::new()),
        }
    }

    pub fn get_or_start(
        &self,
        track_id: &str,
        song_id: i64,
        base_url: &str,
        token: &str,
    ) -> Result<Arc<RamTrackBuffer>, String> {
        if let Ok(mut q) = self.entries.lock() {
            if let Some(pos) = q.iter().position(|b| b.track_id == track_id) {
                let existing = q.remove(pos).unwrap();
                let failed = existing
                    .inner
                    .lock()
                    .map(|g| g.failed_error.is_some() && !g.completed)
                    .unwrap_or(true);
                if !failed {
                    q.push_back(Arc::clone(&existing));
                    return Ok(existing);
                }
            }
        }

        let created = RamTrackBuffer::spawn_download(
            track_id.to_string(),
            song_id,
            base_url.to_string(),
            token.to_string(),
        )?;

        if let Ok(mut q) = self.entries.lock() {
            q.retain(|b| b.track_id != track_id);
            while q.len() >= MAX_CACHED_TRACKS_IN_RAM {
                if let Some(evicted) = q.pop_front() {
                    evicted.cancel();
                }
            }
            q.push_back(Arc::clone(&created));
        }

        Ok(created)
    }

    pub fn get(&self, track_id: &str) -> Option<Arc<RamTrackBuffer>> {
        self.entries
            .lock()
            .ok()?
            .iter()
            .find(|b| b.track_id == track_id)
            .cloned()
    }

    pub fn stats(&self) -> (usize, u64) {
        if let Ok(q) = self.entries.lock() {
            let count = q.len();
            let bytes = q.iter().map(|b| b.buffered_bytes()).sum();
            (count, bytes)
        } else {
            (0, 0)
        }
    }

    pub fn clear(&self) {
        if let Ok(mut q) = self.entries.lock() {
            for b in q.drain(..) {
                b.cancel();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_parser_handles_ip_localhost_and_default_port() {
        let a = parse_http_url("http://192.168.1.42:8765/api/info").unwrap();
        assert_eq!(a.host, "192.168.1.42");
        assert_eq!(a.port, 8765);
        assert_eq!(a.path_and_query, "/api/info");

        let b = parse_http_url("127.0.0.1").unwrap();
        assert_eq!(b.host, "127.0.0.1");
        assert_eq!(b.port, DEFAULT_COMPANION_PORT);
        assert_eq!(normalize_base_url("192.168.0.15:8765/").unwrap(), "http://192.168.0.15:8765");
    }

    #[test]
    fn interval_merging_tracks_sparse_and_contiguous_ranges() {
        let mut inner = RamBufferInner {
            data: vec![0u8; 1024],
            intervals: Vec::new(),
            linear_cursor: 0,
            completed: false,
            failed_error: None,
        };
        inner.add_interval(0, 256);
        inner.add_interval(512, 768);
        assert_eq!(inner.contiguous_available_from(0), 256);
        assert_eq!(inner.contiguous_available_from(300), 0);
        assert_eq!(inner.contiguous_available_from(600), 168);
        assert_eq!(inner.total_buffered_bytes(), 512);

        // Bridging the gap merges into [0, 768)
        inner.add_interval(256, 512);
        assert_eq!(inner.intervals, vec![(0, 768)]);
        assert_eq!(inner.contiguous_available_from(0), 768);
    }

    #[test]
    fn mdns_query_packet_encodes_noma_ptr_question() {
        let pkt = build_mdns_ptr_query("_noma._tcp.local.");
        assert!(pkt.len() > 20);
        // QDCOUNT == 1
        assert_eq!(&pkt[4..6], &[0x00, 0x01]);
        // First label `_noma` (len 5)
        assert_eq!(pkt[12], 5);
        assert_eq!(&pkt[13..18], b"_noma");
    }

    #[test]
    fn ram_track_buffer_streams_into_memory_and_supports_seek_reads() {
        use std::net::TcpListener;

        let payload: Vec<u8> = (0..(600 * 1024)).map(|i| ((i * 17 + 3) & 0xFF) as u8).collect();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server_bytes = payload.clone();

        let srv = thread::spawn(move || {
            // Serve up to 2 connections (primary stream + optional Range request)
            let _ = listener.set_nonblocking(false);
            if let Ok((mut sock, _)) = listener.accept() {
                let mut reader = BufReader::new(sock.try_clone().unwrap());
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap_or(0) > 0 {
                    if line.ends_with("\r\n\r\n") || line == "\r\n" {
                        break;
                    }
                    line.clear();
                }
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: audio/flac\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    server_bytes.len()
                );
                let _ = sock.write_all(header.as_bytes());
                let _ = sock.write_all(&server_bytes);
                let _ = sock.flush();
            }
        });

        let base_url = format!("http://127.0.0.1:{port}");
        let buf = RamTrackBuffer::spawn_download(
            "phone_1".to_string(),
            1,
            base_url,
            "test_token".to_string(),
        )
        .unwrap();

        buf.wait_for_initial_prime().unwrap();

        let mut source = RamStreamMediaSource::new(Arc::clone(&buf));
        let mut head_chunk = vec![0u8; 4096];
        source.read_exact(&mut head_chunk).unwrap();
        assert_eq!(&head_chunk[..], &payload[0..4096]);

        // Seek near the end and read exact bytes
        source.seek(SeekFrom::Start(500 * 1024)).unwrap();
        let mut tail_chunk = vec![0u8; 2048];
        source.read_exact(&mut tail_chunk).unwrap();
        assert_eq!(&tail_chunk[..], &payload[500 * 1024..500 * 1024 + 2048]);

        let _ = srv.join();
        let wait_start = Instant::now();
        while !buf.is_completed() && wait_start.elapsed() < Duration::from_secs(2) {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(buf.is_completed());
        assert!((buf.progress_fraction() - 1.0).abs() < 1e-5);
    }
}
