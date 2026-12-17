# Noma Desktop + Phone Companion — Master Build Plan & Design Spec

> **Purpose:** Self-contained blueprint to hand off to a new agent/chat to build **Noma Desktop** (Windows/macOS/Linux PC music player) + **Noma Android PC Connect** (zero-buffer Wi-Fi/USB lossless streaming & 2-way music transfer).
>
> **Companion Android Repo:** `d:\Code\Noma\`
> **Recommended PC Repo Path:** `d:\Code\NomaDesktop\`

---

## 1. Vision & Core Capabilities

**Noma Desktop** is a fast, lightweight local hi-fi music player for PC with the **exact same visual identity** as Noma Android, plus seamless phone pairing over local Wi-Fi (no internet or cloud required) or USB:

1. **Full Standalone PC Music Player**
   - Local PC music directory picker (supports multiple folders, recursive scan, FLAC / WAV / ALAC / MP3 / AAC / OGG / OPUS).
   - Home showcase, Library (Playlists, Albums, Artists, Genres, Tracks), Now Playing with 52-bar interactive waveform scrubber, Queue Maker with drag-to-reorder, Lyrics (LRCLIB + embedded), Metadata Editor (5 keyless providers: Apple Music, Deezer, MusicBrainz, TheAudioDB, LRCLIB).
2. **Zero-Buffer Phone → PC Lossless Streaming (No Downloading Required)**
   - Browse your phone's entire library, albums, artists, and playlists directly on PC.
   - Play tracks straight from your phone over local Wi-Fi (or USB) with **instant start, zero mid-track buffering, and instant scrubbing**, without permanently saving the files to your PC.
3. **2-Way Wireless Music Transfer**
   - **PC → Phone:** Drag & drop tracks or album folders in Noma Desktop to push them straight into your phone's `Music/` folder (auto-scanned into Android `MediaStore` so they appear in Noma Android immediately).
   - **Phone → PC:** Pull individual tracks, albums, or playlists from phone to a chosen PC folder whenever you *do* want a local copy.

---

## 2. Recommended Tech Stack

### PC Client (`d:\Code\NomaDesktop\`) — **Tauri v2 (Rust + React/TypeScript/Tailwind CSS)**
- **Why:** ~10–15 MB native binary, ~65–110 MB idle RAM, **100% native Rust audio & networking**, and CSS gives pixel-faithful parity with Noma's visual system.
- **Rust Backend (`src-tauri/`):**
  - `symphonia` — pure-Rust lossless/lossy audio decoding (FLAC, WAV, ALAC, MP3, AAC, OGG/Vorbis, OPUS).
  - `cpal` (WASAPI on Windows) — low-latency audio output + device selector.
  - `lofty` — fast native audio metadata & embedded cover art reading/writing (Rust equivalent of TagLib).
  - `tokio` + `reqwest` — async RAM pre-buffering, HTTP Range requests, concurrent cover fetching, and fast file transfers.
  - `mdns-sd` — zero-config local network discovery (`_noma._tcp.local.`) so the PC finds the phone automatically without typing IPs.
- **Frontend (`src/`):**
  - React + TypeScript + Vite + Tailwind CSS + Lucide icons (matching Material Symbols / rounded icons).
  - Real-time waveform & playback state driven by Rust Tauri events/commands (audio **never** touches WebView/JavaScript).

*(Alternative if user prefers zero WebView: Pure Rust with `iced`, keeping the exact same Rust audio + streaming backend.)*

### Android Phone Companion (added to `d:\Code\Noma\`)
- Embedded lightweight HTTP server inside a **Foreground Service** (e.g. Ktor CIO or pure Kotlin `ServerSocket` / NanoHTTPD — keep APK small!).
- Broadcasts `_noma._tcp` via Android `NsdManager`.
- Toggleable in **Profile → Connect to PC** (off by default, shows pairing PIN / QR + live connection status).

---

## 3. Anti-Buffer Architecture (How We Guarantee Zero Stutters)

Most Wi-Fi phone streamers buffer every 5 seconds because they dribble tiny chunks in real time and let Android put Wi-Fi to sleep. **Noma avoids all of that by design:**

1. **Android Wi-Fi & Wake Locks (while PC Connect is ON):**
   - Run server inside a dedicated Foreground Service (`FOREGROUND_SERVICE_DATA_SYNC` or `CONNECTED_DEVICE`).
   - Hold `WifiManager.WifiLock` (`WIFI_MODE_FULL_LOW_LATENCY` on API 29+, `WIFI_MODE_FULL_HIGH_PERF` on API 24–28) + `PowerManager.PARTIAL_WAKE_LOCK` so Android never throttles Wi-Fi when the screen turns off.
   - Release both immediately when the user turns PC Connect OFF.
2. **Full-Track RAM Read-Ahead Buffer on PC (Never Touches Disk):**
   - A 4-minute FLAC (~30 MB) transfers over local Wi-Fi (20–60 MB/s) in **~0.5–1.5 seconds**.
   - As soon as you press Play:
     1. Audio starts immediately (~100ms) once the first ~256 KB arrives.
     2. Meanwhile, a background `tokio` task downloads the rest of the current song into a **PC RAM buffer** at full Wi-Fi speed.
     3. Once cached in RAM (~1s later), **mid-track buffering becomes physically impossible** even if Wi-Fi drops for minutes.
     4. RAM buffer is evicted automatically once you move past the track (zero permanent storage used).
3. **Next-Track Pre-Buffer (Gapless 0ms Skips):**
   - As soon as the active track finishes RAM-buffering (or reaches 50% playback), silently pre-buffer the **next track in the queue** into RAM so skipping or transitioning is instantaneous.
4. **Zero Transcoding + Large Chunks + Concurrency:**
   - Stream raw original bytes via `ContentResolver.openInputStream(uri)` with `128 KB` buffer chunks and HTTP Keep-Alive.
   - Support **`HTTP 206 Partial Content` (`Range: bytes=start-end`)** for instant scrubbing on large 24-bit/96kHz files.
   - Dedicated async worker pool so loading album covers never starves the audio stream.
5. **USB Cable Mode (Zero Wi-Fi Fallback):**
   - `adb forward tcp:8765 tcp:8765` lets Noma Desktop talk to `http://127.0.0.1:8765` over USB at 30–100+ MB/s with <1ms latency.

---

## 4. Exact Phone ↔ PC Local API Protocol

- **Discovery:** mDNS/NSD service `_noma._tcp` on port `8765` (TXT records: `device=<name>`, `version=1`).
- **Pairing / Auth:** Phone displays a 6-digit PIN when PC Connect is enabled.
  - `POST /api/pair` `{ "pin": "482910", "clientName": "Lenovo PC" }` → returns `{ "token": "<random-32-byte-hex>" }`.
  - All subsequent requests send `Authorization: Bearer <token>` (or `?token=...` for image `<img>` URLs).
- **Endpoints:**
  - `GET /api/info` — device name, track count, Noma version, active folder scope.
  - `GET /api/library` — JSON `{ songs: [...], playlists: [...] }` matching Noma Android's `Song` & `UserPlaylist` models (respecting the user's Music Directory filter!).
  - `GET /api/art/{albumId}` — JPEG/PNG album art (`Cache-Control: public, max-age=86400`).
  - `GET /api/stream/{songId}` — streams raw audio bytes; supports `Range: bytes=...` (`206 Partial Content`, `Accept-Ranges: bytes`, `Content-Length`, `Content-Type`).
  - `GET /api/download/{songId}` — same raw bytes with `Content-Disposition: attachment; filename="..."`.
  - `POST /api/upload` — multipart/raw upload with headers `X-Filename`, `X-Relative-Path` (defaults to `Music/Noma/`); writes via Android `MediaStore` (API 29+) or `Music/` (API 24–28) and triggers `MediaScannerConnection.scanFile()` + `PlayerViewModel.loadSongs()`.

---

## 5. Exact Noma Visual Design System (CRITICAL — Match 1:1!)

> **How to ensure the new chat matches Noma Android's exact UI:**
> Always have the agent inspect these source files in `d:\Code\Noma\` before writing UI code:
> - `d:\Code\Noma\app\src\main\kotlin\com\example\noma\ui\theme\Color.kt`
> - `d:\Code\Noma\app\src\main\kotlin\com\example\noma\ui\theme\Type.kt`
> - `d:\Code\Noma\app\src\main\kotlin\com\example\noma\ui\components\ArtworkAmbientColors.kt`
> - `d:\Code\Noma\app\src\main\kotlin\com\example\noma\ui\home\HomeScreen.kt`
> - `d:\Code\Noma\app\src\main\kotlin\com\example\noma\ui\nowplaying\NowPlayingScreen.kt`
> - `d:\Code\Noma\app\src\main\kotlin\com\example\noma\ui\collection\AlbumScreen.kt`
> - `d:\Code\Noma\stitch_assets\` (reference screenshots)

### A. Aesthetic Identity (Strict Rules)
- **Editorial Monochrome Minimalism** — zero neon accents, zero rainbow gradients, zero cluttered badges. Let the album artwork provide the only color on screen.
- **Font Family:** **100% `Plus Jakarta Sans`** everywhere (weights 400, 500, 600, 700, 800). **NO monospace overrides**, no serif fonts.
- **Wordmark:** `NOMA` in `font-weight: 400` (`Normal`), `letter-spacing: 5px`.
- **Three Exact Themes (all required):** **Light Mode**, **Dark Mode**, and **AMOLED Black**.
- **NO translucent frosted glass blur on cards/docks** (explicitly rejected by user!). Use **100% opaque elevated monochrome top-to-bottom depth gradients** + whisper-subtle borders.
- **NO cover-art-colored docks/player bars** (explicitly rejected by user!). Keep the player dock strictly neutral monochrome.
- **Clean Detail Pages:** Solid `NomaBackground` with full-width dissolving hero artwork at top (vertical alpha fade into `NomaBackground`), unboxed track rows separated by `0.6px–1px` subtle dividers (`outlineVariant @ 28%`), and a clean 3-dot (`MoreVert`) button on the right of each row.
- **Rounded Pills & Cards:**
  - Buttons / chips / active tabs / floating player dock: full pill (`border-radius: 9999px`)
  - Primary cards (Home showcase, Recently Played, Settings cards): `border-radius: 16px`
  - Album artwork tiles: `border-radius: 8px–12px` (clean borderless edges on covers), circular (`50%`) for Artist portraits and user avatar.

### B. Exact Color Tokens (Copied from `Color.kt` & `ArtworkAmbientColors.kt`)

| Token | Light Mode | Dark Mode | AMOLED Black |
|---|---|---|---|
| `--bg` (`NomaBackground`) | `#FBF9F9` | `#121316` | `#000000` |
| `--surface-lowest` | `#FFFFFF` | `#1C1E22` | `#0C0C0E` |
| `--surface-low` | `#F5F3F3` | `#181A1E` | `#0A0A0C` |
| `--surface-container` | `#EFEDED` | `#23252A` | `#161619` |
| `--surface-high` | `#E9E8E7` | `#2A2D33` | `#1E1E22` |
| `--surface-highest` | `#E3E2E2` | `#33363D` | `#28282D` |
| `--card-surface` | `rgba(255,255,255,0.90)` | `rgba(28,30,34,0.92)` | `rgba(14,14,17,0.94)` |
| `--on-surface` (Primary text & primary buttons) | `#2B2B2A` | `#F2F2F2` | `#F5F5F5` |
| `--on-primary` (Text on primary buttons) | `#FFFFFF` | `#121316` | `#000000` |
| `--on-surface-variant` (Secondary text) | `#5A5C5C` | `#A6A8AD` | `#A0A2A7` |
| `--outline` | `#747878` | `#7C7F85` | `#75787E` |
| `--outline-variant` | `#C4C7C7` | `#34373E` | `#26262B` |
| `--destructive` | `#E53935` | `#E53935` | `#E53935` |

### C. Sculpted Monochrome Card & Dock Gradients (from `ArtworkAmbientColors.kt`)

```css
/* Home / Elevated Cards */
/* Light */
--card-fill-light:   linear-gradient(180deg, #FFFFFF 0%, #F5F3F3 100%);
--card-border-light: linear-gradient(180deg, #EFEFEF 0%, #E3E5E5 100%);

/* Dark */
--card-fill-dark:    linear-gradient(180deg, #1F2127 0%, #15171C 100%);
--card-border-dark:  linear-gradient(180deg, rgba(255,255,255,0.045) 0%, rgba(255,255,255,0.012) 100%);

/* AMOLED */
--card-fill-amoled:   linear-gradient(180deg, #131418 0%, #0A0B0E 100%);
--card-border-amoled: linear-gradient(180deg, rgba(255,255,255,0.045) 0%, rgba(255,255,255,0.012) 100%);

/* Floating Player Dock / Sidebar Surface */
/* Light */
--dock-fill-light:   linear-gradient(180deg, #FFFFFF 0%, #F1F0F0 100%);
--dock-active-light: #EBEBEB;

/* Dark */
--dock-fill-dark:    linear-gradient(180deg, #282B34 0%, #1A1C22 100%);
--dock-active-dark:  rgba(255,255,255,0.10);

/* AMOLED */
--dock-fill-amoled:   linear-gradient(180deg, #1F2026 0%, #111216 100%);
--dock-active-amoled: rgba(255,255,255,0.11);
```

### D. Desktop Layout Adaptation (Keeping Noma's Soul on a Wide Screen)
- **Left slim navigation rail (~220px):** `NOMA` wordmark at top, `Home`, `Library`, `Queue`, `Phone Connect` (with green/neutral live status dot when paired), `Transfer`, `Metadata Utility`, and `Settings` (Light/Dark/AMOLED + Music Directories + Profile).
- **Main editorial content area:** Generous whitespace, responsive grids for Albums & circular Artists, sculpted Home cards (greeting + Currently Playing editorial showcase + Recently Played + Jump Back In).
- **Bottom floating full-pill player bar:** Exact Noma dock gradient + whisper border — circular artwork, title/artist, centered transport controls (Shuffle, Prev, Play/Pause, Next, Repeat), interactive 52-bar waveform scrubber, right-side source badge (`Local` vs `Phone`), Queue toggle, Lyrics toggle, Audio Output / Volume.
- **Immersive Now Playing view:** Full-window artwork + subtle ambient blurred backdrop + 52-bar waveform + synced lyrics drawer.

---

## 6. Phased Implementation Roadmap

### Phase 1 — Android Companion Server (`d:\Code\Noma\`)
- [x] Add `service/CompanionServerService.kt` (Foreground Service with `WIFI_MODE_FULL_LOW_LATENCY` lock + partial WakeLock + `NsdManager` `_noma._tcp` broadcast).
- [x] Implement embedded async HTTP server with PIN pairing, `/api/info`, `/api/library`, `/api/art/{albumId}`, `/api/stream/{songId}` (with `HTTP 206 Range` support & 128 KB chunks), `/api/download/{songId}`, and `POST /api/upload`.
- [x] Add **PC Connect** card in `ProfileScreen.kt` (toggle ON/OFF, shows local IP + 6-digit PIN + connected PC status).
- [x] Verify with `curl` / browser Range requests and confirm zero stalls with phone screen locked.

### Phase 2 — Noma Desktop Core Player (`d:\Code\NomaDesktop\`)
- [x] Scaffold Tauri v2 (Rust + React + TypeScript + Tailwind CSS) with Plus Jakarta Sans + exact Light / Dark / AMOLED CSS tokens above.
- [x] Build Rust audio engine (`symphonia` + `cpal`) supporting gapless playback, scrubbing, volume, shuffle/repeat, and real-time waveform amplitude extraction.
- [x] Build local PC music folder scanner (`lofty`) + Home, Library (Playlists, Albums, Artists, Genres, Tracks), Album/Playlist/Artist detail pages, Queue Maker (with drag-to-reorder), and Now Playing.

### Phase 3 — Zero-Buffer Phone Streaming
- [x] Add Rust mDNS discovery (`mdns-sd`) + PIN pairing + USB localhost (`127.0.0.1:8765`) auto-detection.
- [x] Build unified source switcher (`All`, `PC Local`, `Phone`) so phone tracks/playlists/albums browse natively.
- [x] Implement **RAM Read-Ahead Buffer** (`tokio` full-track background fetch into memory while playing immediately) + **Next-Track Pre-Buffer** + `HTTP 206 Range` seek fallback.

### Phase 4 — 2-Way Wireless Music Transfer & Polish
- [x] Drag-and-drop **PC → Phone** uploader (with progress bar, folder preservation, automatic Android MediaStore refresh).
- [x] **Phone → PC** downloader (single track, whole album, or playlist to local PC folder).
- [x] Port **Metadata Utility** (5 keyless providers + `lofty` tag writing) and **Synced Lyrics** (`LRCLIB`).

### Phase 5 — Native Windows Polish & Release Build
- [x] Windows SMTC (`souvlaki`) hardware media keys + taskbar/lockscreen metadata & album art overlay.
- [x] System tray icon + playback menu (`Show`, `Play / Pause`, `Prev`, `Next`, `Quit`) + configurable minimize-to-tray on close.
- [x] Custom frameless editorial titlebar (`decorations: false`, drag region, monochrome Minimize / Maximize / Close controls).
- [x] Production Windows release bundle (`npm run tauri build` → `.exe` / `.msi` installers).
