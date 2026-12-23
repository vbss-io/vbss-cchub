use crate::audio::{Resampler, SAMPLE_RATE};
use crate::protocol::{Channel, Emitter, Event};
use crate::timeline::Timeline;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::Sender;
use std::time::Duration;

const POLL: Duration = Duration::from_millis(10);
const RETRY_SAMPLES: u64 = SAMPLE_RATE as u64;
const DEFAULT_CHECK_SAMPLES: u64 = SAMPLE_RATE as u64;
const WAV_CHUNK: usize = SAMPLE_RATE / 50;

#[derive(Debug, Clone, PartialEq)]
pub enum AudioMessage {
    Samples(Vec<f32>),
    Flush,
    Seek(u64),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Mode {
    Listening,
    Paused,
    Stopping,
}

pub struct Switch(AtomicU8);

impl Default for Switch {
    fn default() -> Self {
        Switch(AtomicU8::new(Mode::Listening as u8))
    }
}

impl Switch {
    pub fn get(&self) -> Mode {
        match self.0.load(Ordering::Acquire) {
            0 => Mode::Listening,
            1 => Mode::Paused,
            _ => Mode::Stopping,
        }
    }

    pub fn set(&self, mode: Mode) {
        let _ = self
            .0
            .try_update(Ordering::AcqRel, Ordering::Acquire, |current| {
                (current != Mode::Stopping as u8).then_some(mode as u8)
            });
    }
}

pub trait Clock: Send + Sync {
    fn now(&self) -> u64;
    fn wait(&self, duration: Duration);
}

pub struct Packet {
    pub start: u64,
    pub samples: Vec<f32>,
}

pub trait Stream {
    fn rate(&self) -> usize;
    fn read(&mut self) -> Result<Vec<Packet>, String>;
    fn is_default(&self) -> bool;
}

pub trait Device {
    fn open(&mut self) -> Result<Box<dyn Stream>, String>;
}

struct Connection {
    stream: Box<dyn Stream>,
    resampler: Resampler,
    checked_at: u64,
}

pub struct DeviceSource<'a> {
    pub channel: Channel,
    pub device: Box<dyn Device>,
    pub clock: &'a dyn Clock,
    pub switch: &'a Switch,
    pub emitter: &'a Emitter,
    pub output: Sender<AudioMessage>,
}

struct DeviceState {
    timeline: Timeline,
    connection: Option<Connection>,
    retry_at: u64,
    unavailable: bool,
}

impl DeviceSource<'_> {
    fn warn(&self, code: &'static str, message: &str) {
        self.emitter.emit(&Event::warning(
            code,
            format!("{}: {message}", self.channel.name()),
        ));
    }

    fn send(&self, state: &mut DeviceState, samples: Vec<f32>) {
        if !samples.is_empty() {
            state.timeline.advance(samples.len());
            let _ = self.output.send(AudioMessage::Samples(samples));
        }
    }

    fn connect(&mut self, state: &mut DeviceState) {
        let now = self.clock.now();
        if state.connection.is_some() || now < state.retry_at {
            return;
        }
        let opened = self.device.open();
        if self.switch.get() != Mode::Listening {
            return;
        }
        match opened {
            Ok(stream) => {
                if state.unavailable {
                    self.warn("device_restored", "audio device is available again");
                }
                state.unavailable = false;
                state.connection = Some(Connection {
                    resampler: Resampler::new(stream.rate()),
                    stream,
                    checked_at: now,
                });
            }
            Err(error) => {
                if !state.unavailable {
                    self.warn("device_unavailable", &error);
                }
                state.unavailable = true;
                state.retry_at = self.clock.now() + RETRY_SAMPLES;
            }
        }
    }

    fn drain(&self, state: &mut DeviceState) {
        let Some(mut connection) = state.connection.take() else {
            return;
        };
        match connection.stream.read() {
            Ok(packets) => {
                for packet in packets {
                    let missing = state.timeline.missing_before(packet.start);
                    self.send(state, vec![0.0; missing]);
                    let samples = connection.resampler.push(&packet.samples);
                    self.send(state, samples);
                }
                state.connection = Some(connection);
            }
            Err(error) => self.warn("device_lost", &format!("{error}, reconnecting")),
        }
    }

    fn follow_default(&self, state: &mut DeviceState) {
        let now = self.clock.now();
        let Some(connection) = &mut state.connection else {
            return;
        };
        if now < connection.checked_at + DEFAULT_CHECK_SAMPLES {
            return;
        }
        connection.checked_at = now;
        if !connection.stream.is_default() {
            state.connection = None;
            self.warn(
                "device_changed",
                "default audio device changed, reconnecting",
            );
        }
    }

    pub fn run(mut self) {
        let mut state = DeviceState {
            timeline: Timeline::default(),
            connection: None,
            retry_at: 0,
            unavailable: false,
        };
        loop {
            match self.switch.get() {
                Mode::Stopping => {
                    self.drain(&mut state);
                    return;
                }
                Mode::Paused => {
                    self.drain(&mut state);
                    state.connection = None;
                    let _ = self.output.send(AudioMessage::Flush);
                    while self.switch.get() == Mode::Paused {
                        self.clock.wait(POLL);
                    }
                    let now = self.clock.now();
                    state.timeline.seek(now);
                    state.retry_at = now;
                    let _ = self.output.send(AudioMessage::Seek(now));
                }
                Mode::Listening => {
                    self.connect(&mut state);
                    self.drain(&mut state);
                    self.follow_default(&mut state);
                    let missing = state.timeline.missing_until(self.clock.now());
                    self.send(&mut state, vec![0.0; missing]);
                    self.clock.wait(POLL);
                }
            }
        }
    }
}

pub fn run_wav(
    samples: &[f32],
    fast: bool,
    clock: &dyn Clock,
    switch: &Switch,
    output: &Sender<AudioMessage>,
) {
    let mut position = 0;
    while position < samples.len() {
        match switch.get() {
            Mode::Stopping => return,
            Mode::Paused => {
                let _ = output.send(AudioMessage::Flush);
                while switch.get() == Mode::Paused {
                    clock.wait(POLL);
                }
                if !fast {
                    position = position.max(clock.now() as usize);
                }
                let _ = output.send(AudioMessage::Seek(position as u64));
            }
            Mode::Listening => {
                let end = (position + WAV_CHUNK).min(samples.len());
                if !fast && clock.now() < end as u64 {
                    clock.wait(POLL);
                    continue;
                }
                let _ = output.send(AudioMessage::Samples(samples[position..end].to_vec()));
                position = end;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::testing;
    use std::collections::VecDeque;
    use std::sync::atomic::AtomicU64;
    use std::sync::mpsc::{channel, Receiver};
    use std::sync::{Arc, Mutex};

    type Script = Vec<(u64, Mode)>;

    struct FakeClock {
        now: AtomicU64,
        switch: Arc<Switch>,
        script: Mutex<VecDeque<(u64, Mode)>>,
    }

    impl FakeClock {
        fn new(switch: Arc<Switch>, script: Script) -> Arc<Self> {
            Arc::new(FakeClock {
                now: AtomicU64::new(0),
                switch,
                script: Mutex::new(script.into()),
            })
        }
    }

    impl Clock for FakeClock {
        fn now(&self) -> u64 {
            self.now.load(Ordering::Relaxed)
        }

        fn wait(&self, duration: Duration) {
            let step = duration.as_millis() as u64 * 16;
            let now = self.now.fetch_add(step, Ordering::Relaxed) + step;
            let mut script = self.script.lock().unwrap();
            while script.front().is_some_and(|(at, _)| *at <= now) {
                self.switch.set(script.pop_front().unwrap().1);
            }
        }
    }

    #[derive(Clone, Copy)]
    enum Behavior {
        Missing,
        Silent,
        Plays,
        Fails,
        LosesDefault,
    }

    struct FakeStream {
        clock: Arc<FakeClock>,
        behavior: Behavior,
        sent: u64,
        reads: usize,
    }

    impl Stream for FakeStream {
        fn rate(&self) -> usize {
            SAMPLE_RATE
        }

        fn read(&mut self) -> Result<Vec<Packet>, String> {
            self.reads += 1;
            let start = self.sent;
            self.sent = self.clock.now();
            match self.behavior {
                Behavior::Fails if self.reads > 10 => Err("unplugged".into()),
                Behavior::Silent => Ok(Vec::new()),
                _ => Ok(vec![Packet {
                    start,
                    samples: vec![0.5; (self.sent - start) as usize],
                }]),
            }
        }

        fn is_default(&self) -> bool {
            !matches!(self.behavior, Behavior::LosesDefault)
        }
    }

    struct FakeDevice {
        clock: Arc<FakeClock>,
        behaviors: VecDeque<Behavior>,
        opened: Arc<AtomicU64>,
    }

    impl Device for FakeDevice {
        fn open(&mut self) -> Result<Box<dyn Stream>, String> {
            let behavior = self.behaviors.pop_front().unwrap();
            if matches!(behavior, Behavior::Missing) {
                return Err("no device".into());
            }
            self.opened.fetch_add(1, Ordering::Relaxed);
            Ok(Box::new(FakeStream {
                sent: self.clock.now(),
                clock: self.clock.clone(),
                behavior,
                reads: 0,
            }))
        }
    }

    struct Outcome {
        messages: Vec<AudioMessage>,
        warnings: Vec<String>,
        opened: u64,
    }

    fn collect(receiver: Receiver<AudioMessage>) -> Vec<AudioMessage> {
        receiver.into_iter().collect()
    }

    fn run_device(behaviors: &[Behavior], script: Script) -> Outcome {
        let switch = Arc::new(Switch::default());
        let clock = FakeClock::new(switch.clone(), script);
        let (emitter, captured) = testing::emitter();
        let (output, receiver) = channel();
        let opened = Arc::new(AtomicU64::new(0));
        DeviceSource {
            channel: Channel::Me,
            device: Box::new(FakeDevice {
                clock: clock.clone(),
                behaviors: behaviors.iter().copied().collect(),
                opened: opened.clone(),
            }),
            clock: &*clock,
            switch: &switch,
            emitter: &emitter,
            output,
        }
        .run();
        Outcome {
            messages: collect(receiver),
            warnings: captured
                .of_type("warning")
                .iter()
                .map(|event| event["code"].as_str().unwrap().to_string())
                .collect(),
            opened: opened.load(Ordering::Relaxed),
        }
    }

    fn sample_count(messages: &[AudioMessage]) -> usize {
        messages
            .iter()
            .map(|message| match message {
                AudioMessage::Samples(samples) => samples.len(),
                _ => 0,
            })
            .sum()
    }

    #[test]
    fn stopping_is_final() {
        let switch = Switch::default();
        assert_eq!(switch.get(), Mode::Listening);
        switch.set(Mode::Paused);
        assert_eq!(switch.get(), Mode::Paused);
        switch.set(Mode::Stopping);
        switch.set(Mode::Listening);
        assert_eq!(switch.get(), Mode::Stopping);
    }

    #[test]
    fn a_silent_loopback_keeps_the_clock_moving() {
        let outcome = run_device(&[Behavior::Silent], vec![(32_000, Mode::Stopping)]);
        let total = sample_count(&outcome.messages);
        assert!((30_000..=32_000).contains(&total), "{total}");
        assert!(outcome.warnings.is_empty());
    }

    #[test]
    fn live_audio_is_forwarded_once_and_in_time() {
        let outcome = run_device(&[Behavior::Plays], vec![(32_000, Mode::Stopping)]);
        assert_eq!(sample_count(&outcome.messages), 32_000);
    }

    struct SlowDevice(Arc<Switch>);

    impl Device for SlowDevice {
        fn open(&mut self) -> Result<Box<dyn Stream>, String> {
            self.0.set(Mode::Stopping);
            struct Unread;
            impl Stream for Unread {
                fn rate(&self) -> usize {
                    SAMPLE_RATE
                }
                fn read(&mut self) -> Result<Vec<Packet>, String> {
                    panic!("audio was read after the stop")
                }
                fn is_default(&self) -> bool {
                    true
                }
            }
            Ok(Box::new(Unread))
        }
    }

    #[test]
    fn a_device_that_opens_after_the_stop_is_never_read() {
        let switch = Arc::new(Switch::default());
        let clock = FakeClock::new(switch.clone(), vec![]);
        let (emitter, _) = testing::emitter();
        let (output, receiver) = channel();
        DeviceSource {
            channel: Channel::Others,
            device: Box::new(SlowDevice(switch.clone())),
            clock: &*clock,
            switch: &switch,
            emitter: &emitter,
            output,
        }
        .run();
        assert!(collect(receiver).is_empty());
    }

    #[test]
    fn a_lost_device_is_reopened_with_a_warning() {
        let outcome = run_device(
            &[Behavior::Fails, Behavior::Plays],
            vec![(32_000, Mode::Stopping)],
        );
        assert_eq!(outcome.warnings, ["device_lost"]);
        assert_eq!(outcome.opened, 2);
        assert!(sample_count(&outcome.messages) >= 30_000);
    }

    #[test]
    fn a_new_default_device_is_followed() {
        let outcome = run_device(
            &[Behavior::LosesDefault, Behavior::Plays],
            vec![(48_000, Mode::Stopping)],
        );
        assert_eq!(outcome.warnings, ["device_changed"]);
        assert_eq!(outcome.opened, 2);
    }

    #[test]
    fn a_missing_device_warns_once_and_keeps_trying() {
        let outcome = run_device(
            &[Behavior::Missing, Behavior::Missing, Behavior::Plays],
            vec![(48_000, Mode::Stopping)],
        );
        assert_eq!(outcome.warnings, ["device_unavailable", "device_restored"]);
        assert_eq!(outcome.opened, 1);
    }

    #[test]
    fn pausing_releases_the_device_and_skips_the_pause() {
        let outcome = run_device(
            &[Behavior::Plays, Behavior::Plays],
            vec![
                (16_000, Mode::Paused),
                (80_000, Mode::Listening),
                (96_000, Mode::Stopping),
            ],
        );
        assert_eq!(outcome.opened, 2);
        assert!(outcome.warnings.is_empty());
        let flush = outcome
            .messages
            .iter()
            .position(|message| *message == AudioMessage::Flush)
            .unwrap();
        assert_eq!(outcome.messages[flush + 1], AudioMessage::Seek(80_000));
        assert_eq!(sample_count(&outcome.messages), 32_000);
    }

    fn play_wav(length: usize, fast: bool, script: Script) -> Vec<AudioMessage> {
        let switch = Arc::new(Switch::default());
        let clock = FakeClock::new(switch.clone(), script);
        let (output, receiver) = channel();
        run_wav(&vec![0.5; length], fast, &*clock, &switch, &output);
        drop(output);
        collect(receiver)
    }

    #[test]
    fn a_wav_is_delivered_completely() {
        assert_eq!(sample_count(&play_wav(10_000, true, vec![])), 10_000);
        assert_eq!(sample_count(&play_wav(10_000, false, vec![])), 10_000);
    }

    #[test]
    fn a_wav_paced_in_real_time_stops_midway() {
        let messages = play_wav(160_000, false, vec![(16_000, Mode::Stopping)]);
        assert!(sample_count(&messages) <= 16_000);
    }

    #[test]
    fn pausing_a_wav_discards_what_plays_meanwhile() {
        let messages = play_wav(
            48_000,
            false,
            vec![(16_000, Mode::Paused), (32_000, Mode::Listening)],
        );
        assert!(messages.contains(&AudioMessage::Seek(32_000)));
        assert!((31_000..=32_000).contains(&sample_count(&messages)));
    }
}
