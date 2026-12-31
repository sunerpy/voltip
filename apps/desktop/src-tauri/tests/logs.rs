#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Recording leaves no name of a microphone or a speaker in the log: a headset's is often its
//! owner's, and the id some systems give a device has it in it. That holds for a take, for the level
//! meter, and for the error of a device that does not open, whose own words name it, the ready
//! cue's speaker included. Every line of the process is captured. Its own test binary: the
//! subscriber is the process's.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use voltip_audio::{AudioDevice, AudioError, FakeBackend, Meter, MeterConfig, Signal};
use voltip_core::ReadySound;
use voltip_core::dictation::{AudioSource, CaptureOptions};
use voltip_desktop_lib::audio::AudioHub;
use voltip_desktop_lib::dictation::RecorderAudioSource;

/// In the name and the id of the device.
const OWNER: &str = "张三的 AirPods";

/// Every log line of the process.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    /// The lines since the last call.
    fn take(&self) -> String {
        String::from_utf8(std::mem::take(&mut *self.0.lock().unwrap())).unwrap()
    }
}

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Captured {
    type Writer = Self;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

fn headset() -> AudioDevice {
    AudioDevice { id: format!("bluetooth:{OWNER}"), name: OWNER.into(), is_default: true, sample_rate_hz: Some(48_000), channels: Some(1) }
}

fn backend() -> FakeBackend {
    FakeBackend::new().with_devices(vec![headset()]).with_signal(Signal::Sine { frequency_hz: 440.0, amplitude: 0.5 })
}

/// `lines` say each of `facts` and nothing of the device.
#[track_caller]
fn without_the_owner(lines: &str, facts: &[&str]) {
    assert!(!lines.contains("AirPods") && !lines.contains("张三"), "the device is in the log:\n{lines}");
    for fact in facts {
        assert!(lines.contains(fact), "no {fact:?} in the log:\n{lines}");
    }
}

#[test]
fn no_line_names_the_device() {
    let log = Captured::default();
    tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_ansi(false).with_writer(log.clone()).init();
    let start_with = |backend: FakeBackend, device: Option<&str>, options: CaptureOptions| {
        let hub = Arc::new(AudioHub::with_opener(Box::new(|_, _| Err("no meter".into()))));
        let source = RecorderAudioSource::with_backend(Arc::new(backend), hub);
        source.start(device, Box::new(|_| {}), Box::new(|| {}), options)
    };
    let start = |backend: FakeBackend, device: Option<&str>| start_with(backend, device, CaptureOptions::default());

    let capture = start(backend(), None).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    capture.stop().unwrap();
    without_the_owner(&log.take(), &["dictation capture started", "recorder started", "default=true", "recording finished"]);

    drop(start(backend(), Some(&headset().id)).unwrap());
    without_the_owner(&log.take(), &["chosen=true", "recorder dropped"]);

    drop(start(backend(), Some(&format!("usb:{OWNER}"))).unwrap());
    without_the_owner(&log.take(), &["the chosen microphone is not connected"]);

    let busy = AudioError::Backend(format!("device busy on {OWNER}"));
    let said = start(backend().failing_open(busy), None).err().unwrap().to_string();
    assert!(said.contains(OWNER), "the message on the screen names the device: {said}");
    without_the_owner(&log.take(), &["the recording did not start", "kind=\"backend\""]);

    // docs/dictation.md §30.3: the ready cue's speaker does not open, in both modes that open one.
    for (ready_cue, line) in [
        (ReadySound::On, "the ready cue has no output device; recording without it"),
        (ReadySound::Silent, "the silent ready cue has no output device; recording without it"),
    ] {
        let speaker = backend().failing_cue_output(AudioError::DeviceNotFound(format!("bluetooth:{OWNER}")));
        drop(start_with(speaker, None, CaptureOptions { ready_cue, ..CaptureOptions::default() }).unwrap());
        without_the_owner(&log.take(), &[line, "kind=\"device_not_found\""]);
    }

    drop(Meter::start_with(&backend(), MeterConfig::default(), |_| {}).unwrap());
    without_the_owner(&log.take(), &["level meter started", "level meter stopped"]);
}
