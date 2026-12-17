use std::ffi::c_void;
use std::sync::Mutex;
use std::time::Duration;

use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig};

use crate::models::Track;

#[derive(Debug, Clone)]
pub enum SystemMediaAction {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Stop,
    SeekMs(u64),
}

pub struct SystemMediaBridge {
    controls: Mutex<Option<MediaControls>>,
    last_track_id: Mutex<Option<String>>,
}

impl SystemMediaBridge {
    pub fn init<F>(hwnd: Option<*mut c_void>, on_action: F) -> Self
    where
        F: Fn(SystemMediaAction) + Send + Sync + 'static,
    {
        let config = PlatformConfig {
            dbus_name: "noma_desktop",
            display_name: "NOMA",
            hwnd,
        };

        let controls = match MediaControls::new(config) {
            Ok(mut mc) => {
                let attach_res = mc.attach(move |event: MediaControlEvent| match event {
                    MediaControlEvent::Play => on_action(SystemMediaAction::Play),
                    MediaControlEvent::Pause => on_action(SystemMediaAction::Pause),
                    MediaControlEvent::Toggle => on_action(SystemMediaAction::Toggle),
                    MediaControlEvent::Next => on_action(SystemMediaAction::Next),
                    MediaControlEvent::Previous => on_action(SystemMediaAction::Previous),
                    MediaControlEvent::Stop => on_action(SystemMediaAction::Stop),
                    MediaControlEvent::SetPosition(MediaPosition(dur)) => {
                        on_action(SystemMediaAction::SeekMs(dur.as_millis() as u64));
                    }
                    _ => {}
                });
                if attach_res.is_ok() {
                    Some(mc)
                } else {
                    None
                }
            }
            Err(_) => None,
        };

        Self {
            controls: Mutex::new(controls),
            last_track_id: Mutex::new(None),
        }
    }

    pub fn update_state(&self, track: Option<&Track>, is_playing: bool, position_ms: u64) {
        let Ok(mut guard) = self.controls.lock() else {
            return;
        };
        let Some(mc) = guard.as_mut() else {
            return;
        };

        match track {
            Some(t) => {
                let track_changed = {
                    let mut last = self.last_track_id.lock().unwrap();
                    if last.as_deref() != Some(t.id.as_str()) {
                        *last = Some(t.id.clone());
                        true
                    } else {
                        false
                    }
                };

                if track_changed {
                    let cover_url = t.art_path.as_deref().map(|p| {
                        if p.starts_with("http://") || p.starts_with("https://") {
                            p.to_string()
                        } else {
                            // Windows SMTC accepts file:/// URIs for local cover art
                            format!("file:///{}", p.replace('\\', "/"))
                        }
                    });
                    let duration = if t.duration_ms > 0 {
                        Some(Duration::from_millis(t.duration_ms))
                    } else {
                        None
                    };

                    let _ = mc.set_metadata(MediaMetadata {
                        title: Some(t.title.as_str()),
                        artist: Some(t.artist.as_str()),
                        album: Some(t.album.as_str()),
                        cover_url: cover_url.as_deref(),
                        duration,
                    });
                }

                let progress = Some(MediaPosition(Duration::from_millis(position_ms)));
                let playback = if is_playing {
                    MediaPlayback::Playing { progress }
                } else {
                    MediaPlayback::Paused { progress }
                };
                let _ = mc.set_playback(playback);
            }
            None => {
                if let Ok(mut last) = self.last_track_id.lock() {
                    *last = None;
                }
                let _ = mc.set_playback(MediaPlayback::Stopped);
            }
        }
    }
}
