use std::collections::VecDeque;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, Stream};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

const RING_BUFFER_SECONDS: usize = 1;

pub enum AudioCommand {
    PlayFile {
        path: PathBuf,
        session_id: u64,
        start_ms: u64,
    },
    PlayMediaSource {
        source: Box<dyn MediaSource>,
        ext_hint: Option<String>,
        session_id: u64,
        start_ms: u64,
    },
    Pause,
    Resume,
    Stop,
    Seek(u64),
    SetVolume(f32),
    SetOutputDevice(Option<String>),
}

struct RingBuffer {
    samples: VecDeque<f32>,
    max_samples: usize,
    eof: bool,
    eof_notified: bool,
    active_session: u64,
}

impl RingBuffer {
    fn new(max_samples: usize) -> Self {
        Self {
            samples: VecDeque::with_capacity(max_samples),
            max_samples,
            eof: false,
            eof_notified: false,
            active_session: 0,
        }
    }

    fn clear_for_session(&mut self, session_id: u64) {
        self.samples.clear();
        self.eof = false;
        self.eof_notified = false;
        self.active_session = session_id;
    }

    fn clear_for_seek(&mut self) {
        self.samples.clear();
        self.eof = false;
        self.eof_notified = false;
    }
}

pub struct AudioTelemetry {
    pub is_playing: AtomicBool,
    pub position_ms: AtomicU64,
    pub duration_ms: AtomicU64,
    pub volume_bits: AtomicU32,
    pub live_level_bits: AtomicU32,
    pub output_device_name: Mutex<String>,
}

impl AudioTelemetry {
    pub fn volume(&self) -> f32 {
        f32::from_bits(self.volume_bits.load(Ordering::Relaxed))
    }

    pub fn live_level(&self) -> f32 {
        f32::from_bits(self.live_level_bits.load(Ordering::Relaxed))
    }

    pub fn output_name(&self) -> String {
        self.output_device_name
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "System Default".to_string())
    }
}

pub struct AudioEngine {
    cmd_tx: mpsc::Sender<AudioCommand>,
    pub telemetry: Arc<AudioTelemetry>,
}

impl AudioEngine {
    pub fn start<F>(initial_volume: f32, on_track_ended: F) -> Self
    where
        F: Fn(u64) + Send + Sync + 'static,
    {
        let (cmd_tx, cmd_rx) = mpsc::channel::<AudioCommand>();
        let telemetry = Arc::new(AudioTelemetry {
            is_playing: AtomicBool::new(false),
            position_ms: AtomicU64::new(0),
            duration_ms: AtomicU64::new(0),
            volume_bits: AtomicU32::new(initial_volume.clamp(0.0, 1.0).to_bits()),
            live_level_bits: AtomicU32::new(0.0f32.to_bits()),
            output_device_name: Mutex::new("System Default".to_string()),
        });

        let telemetry_clone = Arc::clone(&telemetry);
        let on_ended = Arc::new(on_track_ended);

        thread::Builder::new()
            .name("noma-audio-engine".to_string())
            .spawn(move || {
                audio_worker_loop(cmd_rx, telemetry_clone, on_ended);
            })
            .expect("Failed to spawn Noma audio worker thread");

        Self { cmd_tx, telemetry }
    }

    pub fn send(&self, cmd: AudioCommand) {
        let _ = self.cmd_tx.send(cmd);
    }

    pub fn list_output_devices() -> Vec<String> {
        let host = cpal::default_host();
        let mut names = vec!["System Default".to_string()];
        if let Ok(devices) = host.output_devices() {
            for dev in devices {
                if let Ok(name) = dev.name() {
                    if !name.trim().is_empty() && !names.contains(&name) {
                        names.push(name);
                    }
                }
            }
        }
        names
    }
}

struct ActiveDecoder {
    format: Box<dyn symphonia::core::formats::FormatReader>,
    decoder: Box<dyn symphonia::core::codecs::Decoder>,
    track_id: u32,
    src_sample_rate: u32,
    session_id: u64,
    resampler: LinearStereoResampler,
}

fn audio_worker_loop(
    cmd_rx: mpsc::Receiver<AudioCommand>,
    telemetry: Arc<AudioTelemetry>,
    on_track_ended: Arc<dyn Fn(u64) + Send + Sync>,
) {
    let mut selected_device_name: Option<String> = None;
    let ring = Arc::new((Mutex::new(RingBuffer::new(48_000 * 2 * RING_BUFFER_SECONDS)), Condvar::new()));
    let played_frames = Arc::new(AtomicU64::new(0));
    let output_rate_atomic = Arc::new(AtomicU32::new(48_000));

    let mut output_stream_holder: Option<(Stream, u32, usize)> = None;
    if let Some((stream, rate, ch, name)) =
        build_cpal_output(None, &ring, &telemetry, &played_frames, &on_track_ended)
    {
        output_rate_atomic.store(rate, Ordering::Relaxed);
        if let Ok(mut g) = telemetry.output_device_name.lock() {
            *g = name;
        }
        if let Ok(mut rb) = ring.0.lock() {
            rb.max_samples = (rate as usize) * ch.max(2) * RING_BUFFER_SECONDS;
        }
        output_stream_holder = Some((stream, rate, ch));
    }

    let mut active_decoder: Option<ActiveDecoder> = None;

    loop {
        // Process all pending commands first; block if nothing is actively playing/decoding
        let should_decode = active_decoder.is_some() && telemetry.is_playing.load(Ordering::Relaxed);
        let cmd_opt = if should_decode {
            match cmd_rx.try_recv() {
                Ok(c) => Some(c),
                Err(mpsc::TryRecvError::Empty) => None,
                Err(mpsc::TryRecvError::Disconnected) => break,
            }
        } else {
            match cmd_rx.recv_timeout(Duration::from_millis(60)) {
                Ok(c) => Some(c),
                Err(mpsc::RecvTimeoutError::Timeout) => None,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        };

        if let Some(cmd) = cmd_opt {
            match cmd {
                AudioCommand::PlayFile {
                    path,
                    session_id,
                    start_ms,
                } => {
                    // Ensure output device exists (handles cases where audio device was plugged in later)
                    if output_stream_holder.is_none() {
                        if let Some((stream, rate, ch, name)) = build_cpal_output(
                            selected_device_name.as_deref(),
                            &ring,
                            &telemetry,
                            &played_frames,
                            &on_track_ended,
                        ) {
                            output_rate_atomic.store(rate, Ordering::Relaxed);
                            if let Ok(mut g) = telemetry.output_device_name.lock() {
                                *g = name;
                            }
                            if let Ok(mut rb) = ring.0.lock() {
                                rb.max_samples = (rate as usize) * ch.max(2) * RING_BUFFER_SECONDS;
                            }
                            output_stream_holder = Some((stream, rate, ch));
                        }
                    }

                    let out_rate = output_rate_atomic.load(Ordering::Relaxed).max(8_000);
                    {
                        let (lock, cvar) = &*ring;
                        if let Ok(mut rb) = lock.lock() {
                            rb.clear_for_session(session_id);
                        }
                        cvar.notify_all();
                    }

                    match open_decoder(&path, session_id, out_rate) {
                        Ok((mut dec, dur_ms)) => {
                            if dur_ms > 0 {
                                telemetry.duration_ms.store(dur_ms, Ordering::Relaxed);
                            }
                            if start_ms > 0 {
                                let _ = seek_decoder(&mut dec, start_ms);
                            }
                            let start_frames = (start_ms as u128 * out_rate as u128 / 1000) as u64;
                            played_frames.store(start_frames, Ordering::Relaxed);
                            telemetry.position_ms.store(start_ms, Ordering::Relaxed);
                            telemetry.is_playing.store(true, Ordering::Relaxed);
                            active_decoder = Some(dec);
                        }
                        Err(_) => {
                            active_decoder = None;
                            telemetry.is_playing.store(false, Ordering::Relaxed);
                            telemetry.live_level_bits.store(0.0f32.to_bits(), Ordering::Relaxed);
                        }
                    }
                }
                AudioCommand::PlayMediaSource {
                    source,
                    ext_hint,
                    session_id,
                    start_ms,
                } => {
                    if output_stream_holder.is_none() {
                        if let Some((stream, rate, ch, name)) = build_cpal_output(
                            selected_device_name.as_deref(),
                            &ring,
                            &telemetry,
                            &played_frames,
                            &on_track_ended,
                        ) {
                            output_rate_atomic.store(rate, Ordering::Relaxed);
                            if let Ok(mut g) = telemetry.output_device_name.lock() {
                                *g = name;
                            }
                            if let Ok(mut rb) = ring.0.lock() {
                                rb.max_samples = (rate as usize) * ch.max(2) * RING_BUFFER_SECONDS;
                            }
                            output_stream_holder = Some((stream, rate, ch));
                        }
                    }

                    let out_rate = output_rate_atomic.load(Ordering::Relaxed).max(8_000);
                    {
                        let (lock, cvar) = &*ring;
                        if let Ok(mut rb) = lock.lock() {
                            rb.clear_for_session(session_id);
                        }
                        cvar.notify_all();
                    }

                    match open_decoder_from_source(source, ext_hint.as_deref(), session_id, out_rate)
                    {
                        Ok((mut dec, dur_ms)) => {
                            if dur_ms > 0 {
                                telemetry.duration_ms.store(dur_ms, Ordering::Relaxed);
                            }
                            if start_ms > 0 {
                                let _ = seek_decoder(&mut dec, start_ms);
                            }
                            let start_frames = (start_ms as u128 * out_rate as u128 / 1000) as u64;
                            played_frames.store(start_frames, Ordering::Relaxed);
                            telemetry.position_ms.store(start_ms, Ordering::Relaxed);
                            telemetry.is_playing.store(true, Ordering::Relaxed);
                            active_decoder = Some(dec);
                        }
                        Err(_) => {
                            active_decoder = None;
                            telemetry.is_playing.store(false, Ordering::Relaxed);
                            telemetry.live_level_bits.store(0.0f32.to_bits(), Ordering::Relaxed);
                        }
                    }
                }
                AudioCommand::Pause => {
                    telemetry.is_playing.store(false, Ordering::Relaxed);
                    telemetry.live_level_bits.store(0.0f32.to_bits(), Ordering::Relaxed);
                }
                AudioCommand::Resume => {
                    if active_decoder.is_some() {
                        telemetry.is_playing.store(true, Ordering::Relaxed);
                    }
                }
                AudioCommand::Stop => {
                    active_decoder = None;
                    telemetry.is_playing.store(false, Ordering::Relaxed);
                    telemetry.position_ms.store(0, Ordering::Relaxed);
                    telemetry.live_level_bits.store(0.0f32.to_bits(), Ordering::Relaxed);
                    let (lock, cvar) = &*ring;
                    if let Ok(mut rb) = lock.lock() {
                        rb.clear_for_session(0);
                    }
                    cvar.notify_all();
                }
                AudioCommand::Seek(target_ms) => {
                    let out_rate = output_rate_atomic.load(Ordering::Relaxed).max(8_000);
                    if let Some(dec) = active_decoder.as_mut() {
                        if seek_decoder(dec, target_ms).is_ok() {
                            dec.resampler.reset();
                            let (lock, cvar) = &*ring;
                            if let Ok(mut rb) = lock.lock() {
                                rb.clear_for_seek();
                            }
                            cvar.notify_all();
                            let frames = (target_ms as u128 * out_rate as u128 / 1000) as u64;
                            played_frames.store(frames, Ordering::Relaxed);
                            telemetry.position_ms.store(target_ms, Ordering::Relaxed);
                        }
                    }
                }
                AudioCommand::SetVolume(vol) => {
                    telemetry
                        .volume_bits
                        .store(vol.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
                }
                AudioCommand::SetOutputDevice(device_name) => {
                    selected_device_name = device_name
                        .filter(|s| !s.trim().is_empty() && s != "System Default");
                    // Drop old stream before opening new one
                    output_stream_holder = None;
                    if let Some((stream, rate, ch, name)) = build_cpal_output(
                        selected_device_name.as_deref(),
                        &ring,
                        &telemetry,
                        &played_frames,
                        &on_track_ended,
                    ) {
                        let old_ms = telemetry.position_ms.load(Ordering::Relaxed);
                        output_rate_atomic.store(rate, Ordering::Relaxed);
                        played_frames.store(
                            (old_ms as u128 * rate as u128 / 1000) as u64,
                            Ordering::Relaxed,
                        );
                        if let Ok(mut g) = telemetry.output_device_name.lock() {
                            *g = name;
                        }
                        if let Ok(mut rb) = ring.0.lock() {
                            rb.max_samples = (rate as usize) * ch.max(2) * RING_BUFFER_SECONDS;
                            rb.clear_for_seek();
                        }
                        if let Some(dec) = active_decoder.as_mut() {
                            dec.resampler = LinearStereoResampler::new(dec.src_sample_rate, rate);
                        }
                        output_stream_holder = Some((stream, rate, ch));
                    }
                }
            }
            continue;
        }

        // Update position from played_frames
        let out_rate = output_rate_atomic.load(Ordering::Relaxed).max(8_000) as u64;
        if active_decoder.is_some() {
            let frames = played_frames.load(Ordering::Relaxed);
            let pos_ms = frames.saturating_mul(1000) / out_rate;
            telemetry.position_ms.store(pos_ms, Ordering::Relaxed);
        }

        // Decode next packet into ring buffer when playing and buffer has room
        if !telemetry.is_playing.load(Ordering::Relaxed) {
            continue;
        }

        let Some(dec) = active_decoder.as_mut() else {
            continue;
        };

        // Backpressure: wait briefly if ring buffer is > 75% full
        {
            let (lock, cvar) = &*ring;
            if let Ok(rb) = lock.lock() {
                if rb.samples.len() >= (rb.max_samples * 3) / 4 {
                    let _ = cvar.wait_timeout(rb, Duration::from_millis(12));
                    continue;
                }
            }
        }

        match dec.format.next_packet() {
            Ok(packet) => {
                if packet.track_id() != dec.track_id {
                    continue;
                }
                match dec.decoder.decode(&packet) {
                    Ok(decoded) => {
                        let spec = *decoded.spec();
                        let frames = decoded.frames();
                        if frames == 0 {
                            continue;
                        }
                        let mut sample_buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
                        sample_buf.copy_interleaved_ref(decoded);
                        let raw = sample_buf.samples();
                        let src_ch = spec.channels.count().max(1);
                        let stereo = downmix_to_stereo(raw, src_ch);
                        let resampled = dec.resampler.process(&stereo);

                        let (lock, _) = &*ring;
                        if let Ok(mut rb) = lock.lock() {
                            if rb.active_session == dec.session_id {
                                rb.samples.extend(resampled);
                            }
                        }
                    }
                    Err(SymphoniaError::DecodeError(_)) => {
                        // Tolerate minor corrupt packet
                    }
                    Err(_) => {
                        mark_eof(&ring, dec.session_id);
                        active_decoder = None;
                    }
                }
            }
            Err(SymphoniaError::IoError(err)) if err.kind() == std::io::ErrorKind::UnexpectedEof => {
                mark_eof(&ring, dec.session_id);
                active_decoder = None;
            }
            Err(SymphoniaError::ResetRequired) => {
                dec.decoder.reset();
            }
            Err(_) => {
                mark_eof(&ring, dec.session_id);
                active_decoder = None;
            }
        }
    }

    drop(output_stream_holder);
}

fn mark_eof(ring: &Arc<(Mutex<RingBuffer>, Condvar)>, session_id: u64) {
    if let Ok(mut rb) = ring.0.lock() {
        if rb.active_session == session_id {
            rb.eof = true;
        }
    }
}

fn open_decoder(path: &Path, session_id: u64, output_rate: u32) -> Result<(ActiveDecoder, u64), String> {
    let file = File::open(path).map_err(|e| format!("Failed to open audio file: {e}"))?;
    let ext = path.extension().and_then(|e| e.to_str());
    open_decoder_from_source(Box::new(file), ext, session_id, output_rate)
}

fn open_decoder_from_source(
    source: Box<dyn MediaSource>,
    ext_hint: Option<&str>,
    session_id: u64,
    output_rate: u32,
) -> Result<(ActiveDecoder, u64), String> {
    let mss = MediaSourceStream::new(source, Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = ext_hint {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("Unsupported audio format: {e}"))?;

    let format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| "No decodable audio track found".to_string())?;

    let track_id = track.id;
    let src_sample_rate = track.codec_params.sample_rate.unwrap_or(44_100);

    let duration_ms = match (track.codec_params.n_frames, track.codec_params.sample_rate) {
        (Some(n_frames), Some(sr)) if sr > 0 => (n_frames as u128 * 1000 / sr as u128) as u64,
        _ => 0,
    };

    let decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("Failed to create audio decoder: {e}"))?;

    let resampler = LinearStereoResampler::new(src_sample_rate, output_rate);

    Ok((
        ActiveDecoder {
            format,
            decoder,
            track_id,
            src_sample_rate,
            session_id,
            resampler,
        },
        duration_ms,
    ))
}

fn seek_decoder(dec: &mut ActiveDecoder, target_ms: u64) -> Result<(), String> {
    let secs = target_ms / 1000;
    let frac = (target_ms % 1000) as f64 / 1000.0;
    dec.format
        .seek(
            SeekMode::Accurate,
            SeekTo::Time {
                time: Time::new(secs, frac),
                track_id: Some(dec.track_id),
            },
        )
        .map_err(|e| format!("Seek failed: {e}"))?;
    dec.decoder.reset();
    Ok(())
}

fn build_cpal_output(
    preferred_name: Option<&str>,
    ring: &Arc<(Mutex<RingBuffer>, Condvar)>,
    telemetry: &Arc<AudioTelemetry>,
    played_frames: &Arc<AtomicU64>,
    on_track_ended: &Arc<dyn Fn(u64) + Send + Sync>,
) -> Option<(Stream, u32, usize, String)> {
    let host = cpal::default_host();
    let device = if let Some(target) = preferred_name {
        host.output_devices()
            .ok()
            .and_then(|mut devs| devs.find(|d| d.name().ok().as_deref() == Some(target)))
            .or_else(|| host.default_output_device())
    } else {
        host.default_output_device()
    }?;

    let device_name = device.name().unwrap_or_else(|_| "System Default".to_string());
    let config = device.default_output_config().ok()?;
    let sample_rate = config.sample_rate().0;
    let channels = config.channels() as usize;
    let sample_format = config.sample_format();
    let stream_config: cpal::StreamConfig = config.into();

    let stream = match sample_format {
        SampleFormat::F32 => create_typed_stream::<f32>(
            &device,
            &stream_config,
            channels,
            ring,
            telemetry,
            played_frames,
            on_track_ended,
        ),
        SampleFormat::I16 => create_typed_stream::<i16>(
            &device,
            &stream_config,
            channels,
            ring,
            telemetry,
            played_frames,
            on_track_ended,
        ),
        SampleFormat::U16 => create_typed_stream::<u16>(
            &device,
            &stream_config,
            channels,
            ring,
            telemetry,
            played_frames,
            on_track_ended,
        ),
        _ => return None,
    }?;

    stream.play().ok()?;
    Some((stream, sample_rate, channels, device_name))
}

fn create_typed_stream<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    channels: usize,
    ring: &Arc<(Mutex<RingBuffer>, Condvar)>,
    telemetry: &Arc<AudioTelemetry>,
    played_frames: &Arc<AtomicU64>,
    on_track_ended: &Arc<dyn Fn(u64) + Send + Sync>,
) -> Option<Stream>
where
    T: SizedSample + FromSample<f32>,
{
    let ring = Arc::clone(ring);
    let telemetry = Arc::clone(telemetry);
    let played_frames = Arc::clone(played_frames);
    let on_track_ended = Arc::clone(on_track_ended);
    let ch = channels.max(1);

    device
        .build_output_stream(
            config,
            move |output: &mut [T], _: &cpal::OutputCallbackInfo| {
                let playing = telemetry.is_playing.load(Ordering::Relaxed);
                let vol = telemetry.volume();

                if !playing {
                    for s in output.iter_mut() {
                        *s = T::EQUILIBRIUM;
                    }
                    return;
                }

                let (lock, cvar) = &*ring;
                let mut ended_session: Option<u64> = None;
                let mut frames_consumed: u64 = 0;
                let mut peak: f32 = 0.0;

                if let Ok(mut rb) = lock.try_lock() {
                    let frame_count = output.len() / ch;
                    for f in 0..frame_count {
                        let left = rb.samples.pop_front();
                        let right = rb.samples.pop_front();
                        match (left, right) {
                            (Some(l), Some(r)) => {
                                let sl = (l * vol).clamp(-1.0, 1.0);
                                let sr = (r * vol).clamp(-1.0, 1.0);
                                peak = peak.max(sl.abs()).max(sr.abs());
                                frames_consumed += 1;

                                let base = f * ch;
                                if ch == 1 {
                                    output[base] = T::from_sample((sl + sr) * 0.5);
                                } else {
                                    output[base] = T::from_sample(sl);
                                    output[base + 1] = T::from_sample(sr);
                                    for extra in 2..ch {
                                        output[base + extra] = T::EQUILIBRIUM;
                                    }
                                }
                            }
                            _ => {
                                let base = f * ch;
                                for c in 0..ch {
                                    output[base + c] = T::EQUILIBRIUM;
                                }
                            }
                        }
                    }

                    if rb.eof && rb.samples.is_empty() && !rb.eof_notified && rb.active_session != 0
                    {
                        rb.eof_notified = true;
                        ended_session = Some(rb.active_session);
                    }

                    if rb.samples.len() < rb.max_samples / 2 {
                        cvar.notify_one();
                    }
                } else {
                    for s in output.iter_mut() {
                        *s = T::EQUILIBRIUM;
                    }
                }

                if frames_consumed > 0 {
                    played_frames.fetch_add(frames_consumed, Ordering::Relaxed);
                }
                telemetry
                    .live_level_bits
                    .store(peak.to_bits(), Ordering::Relaxed);

                if let Some(session_id) = ended_session {
                    telemetry.is_playing.store(false, Ordering::Relaxed);
                    telemetry
                        .live_level_bits
                        .store(0.0f32.to_bits(), Ordering::Relaxed);
                    let cb = Arc::clone(&on_track_ended);
                    thread::spawn(move || cb(session_id));
                }
            },
            |_err| {},
            None,
        )
        .ok()
}

pub fn downmix_to_stereo(samples: &[f32], channels: usize) -> Vec<f32> {
    if channels == 2 {
        return samples.to_vec();
    }
    if channels == 1 {
        let mut out = Vec::with_capacity(samples.len() * 2);
        for &s in samples {
            out.push(s);
            out.push(s);
        }
        return out;
    }
    let frames = samples.len() / channels;
    let mut out = Vec::with_capacity(frames * 2);
    for f in 0..frames {
        let base = f * channels;
        out.push(samples[base]);
        out.push(samples[base + 1]);
    }
    out
}

pub struct LinearStereoResampler {
    ratio: f64,
    phase: f64,
    prev_l: f32,
    prev_r: f32,
    initialized: bool,
}

impl LinearStereoResampler {
    pub fn new(src_rate: u32, dst_rate: u32) -> Self {
        let ratio = (src_rate.max(1) as f64) / (dst_rate.max(1) as f64);
        Self {
            ratio,
            phase: 0.0,
            prev_l: 0.0,
            prev_r: 0.0,
            initialized: false,
        }
    }

    pub fn reset(&mut self) {
        self.phase = 0.0;
        self.prev_l = 0.0;
        self.prev_r = 0.0;
        self.initialized = false;
    }

    pub fn process(&mut self, stereo_in: &[f32]) -> Vec<f32> {
        if (self.ratio - 1.0).abs() < 1e-6 {
            return stereo_in.to_vec();
        }
        let in_frames = stereo_in.len() / 2;
        if in_frames == 0 {
            return Vec::new();
        }
        if !self.initialized {
            self.prev_l = stereo_in[0];
            self.prev_r = stereo_in[1];
            self.initialized = true;
        }

        let est_out = ((in_frames as f64) / self.ratio).ceil() as usize + 4;
        let mut out = Vec::with_capacity(est_out * 2);

        while self.phase < in_frames as f64 {
            let idx = self.phase.floor() as isize;
            let frac = (self.phase - idx as f64) as f32;

            let (l0, r0) = if idx <= 0 {
                (self.prev_l, self.prev_r)
            } else {
                let u = (idx - 1) as usize;
                (stereo_in[u * 2], stereo_in[u * 2 + 1])
            };
            let u1 = (idx.max(0) as usize).min(in_frames - 1);
            let (l1, r1) = (stereo_in[u1 * 2], stereo_in[u1 * 2 + 1]);

            out.push(l0 + (l1 - l0) * frac);
            out.push(r0 + (r1 - r0) * frac);
            self.phase += self.ratio;
        }

        self.phase -= in_frames as f64;
        self.prev_l = stereo_in[(in_frames - 1) * 2];
        self.prev_r = stereo_in[(in_frames - 1) * 2 + 1];
        out
    }
}

/// Decodes real amplitude envelope peaks from an audio file into `bars` normalized buckets (`0.14..=1.0`).
pub fn extract_waveform_peaks(path: &Path, bars: usize) -> Option<Vec<f32>> {
    let file = File::open(path).ok()?;
    let ext = path.extension().and_then(|e| e.to_str());
    extract_waveform_peaks_from_source(Box::new(file), ext, bars)
}

pub fn extract_waveform_peaks_from_source(
    source: Box<dyn MediaSource>,
    ext_hint: Option<&str>,
    bars: usize,
) -> Option<Vec<f32>> {
    if bars == 0 {
        return Some(Vec::new());
    }
    let mss = MediaSourceStream::new(source, Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = ext_hint {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .ok()?;
    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)?;
    let track_id = track.id;
    let total_frames = track.codec_params.n_frames;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .ok()?;

    let mut packet_peaks: Vec<f32> = Vec::with_capacity(4096);
    let mut bucket_sum = vec![0.0f64; bars];
    let mut bucket_cnt = vec![0u64; bars];
    let mut processed_frames: u64 = 0;

    // Limit heavy decode work on multi-hour mixes while giving crisp accuracy on normal songs
    let max_packets = 12_000usize;
    let mut packets = 0usize;

    while packets < max_packets {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        packets += 1;
        let Ok(decoded) = decoder.decode(&packet) else {
            continue;
        };
        let frames = decoded.frames();
        if frames == 0 {
            continue;
        }
        let spec = *decoded.spec();
        let mut sbuf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        sbuf.copy_interleaved_ref(decoded);
        let samples = sbuf.samples();
        // Fast strided RMS over the packet
        let stride = (samples.len() / 64).max(1);
        let mut sq_sum = 0.0f64;
        let mut n = 0usize;
        let mut i = 0;
        while i < samples.len() {
            let v = samples[i] as f64;
            sq_sum += v * v;
            n += 1;
            i += stride;
        }
        let rms = if n > 0 { (sq_sum / n as f64).sqrt() as f32 } else { 0.0 };

        if let Some(total) = total_frames.filter(|&t| t > 0) {
            let bucket = ((processed_frames as u128 * bars as u128) / total as u128)
                .min((bars - 1) as u128) as usize;
            bucket_sum[bucket] += rms as f64;
            bucket_cnt[bucket] += 1;
        } else {
            packet_peaks.push(rms);
        }
        processed_frames += frames as u64;
    }

    let raw_bars: Vec<f32> = if total_frames.is_some() && bucket_cnt.iter().any(|&c| c > 0) {
        (0..bars)
            .map(|b| {
                if bucket_cnt[b] > 0 {
                    (bucket_sum[b] / bucket_cnt[b] as f64) as f32
                } else {
                    0.0
                }
            })
            .collect()
    } else if !packet_peaks.is_empty() {
        (0..bars)
            .map(|b| {
                let start = (b * packet_peaks.len()) / bars;
                let end = (((b + 1) * packet_peaks.len()) / bars).max(start + 1).min(packet_peaks.len());
                let slice = &packet_peaks[start..end];
                slice.iter().sum::<f32>() / slice.len().max(1) as f32
            })
            .collect()
    } else {
        return None;
    };

    let max_val = raw_bars.iter().cloned().fold(0.0f32, f32::max);
    if max_val <= 1e-5 {
        return None;
    }

    Some(
        raw_bars
            .into_iter()
            .map(|v| {
                // Mild gamma curve so quiet verses remain legible while peaks pop
                let norm = (v / max_val).clamp(0.0, 1.0).powf(0.72);
                0.14 + norm * 0.86
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stereo_downmix_handles_mono_and_surround() {
        let mono = downmix_to_stereo(&[0.5, -0.25], 1);
        assert_eq!(mono, vec![0.5, 0.5, -0.25, -0.25]);

        let quad = downmix_to_stereo(&[0.1, 0.2, 0.3, 0.4, -0.1, -0.2, 0.0, 0.0], 4);
        assert_eq!(quad, vec![0.1, 0.2, -0.1, -0.2]);
    }

    #[test]
    fn resampler_preserves_length_ratio() {
        let mut r = LinearStereoResampler::new(44_100, 48_000);
        let input = vec![0.25f32; 4410 * 2]; // 100ms @ 44.1 kHz stereo
        let output = r.process(&input);
        let out_frames = output.len() / 2;
        assert!((out_frames as i32 - 4800).abs() <= 4, "got {out_frames}");
    }
}
