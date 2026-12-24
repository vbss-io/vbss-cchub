use crate::audio::{samples_to_ms, LevelMeter, SAMPLE_RATE};
use crate::protocol::{Channel, Command, Emitter, Event};
use crate::segmenter::{Segmenter, SpeechDetector, Utterance, PRE_ROLL};
use crate::source::{AudioMessage, Mode, Switch};
use crate::voices::{VoiceCommands, VoiceQueue};
use std::io::BufRead;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

const FLUSH_LIMIT: Duration = Duration::from_secs(5);
const ABORT_GRACE: Duration = Duration::from_secs(1);
const STALL_CHECK: Duration = Duration::from_millis(500);
const STALL_CHECKS_BEFORE_WARNING: u32 = 4;
const SUPERVISE_INTERVAL: Duration = Duration::from_millis(100);

pub trait Transcriber: Send {
    fn transcribe(&mut self, audio: &[f32]) -> Result<String, String>;
}

#[derive(Default)]
pub struct Deadline(OnceLock<Instant>);

impl Deadline {
    pub fn start(&self, limit: Duration) {
        self.0.get_or_init(|| Instant::now() + limit);
    }

    pub fn remaining(&self) -> Option<Duration> {
        self.0
            .get()
            .map(|at| at.saturating_duration_since(Instant::now()))
    }

    pub fn passed(&self) -> bool {
        self.passed_by(Duration::ZERO)
    }

    fn passed_by(&self, grace: Duration) -> bool {
        self.0.get().is_some_and(|at| Instant::now() >= *at + grace)
    }
}

#[derive(Debug, PartialEq)]
pub enum Control {
    Command(Command),
    UnknownCommand,
    Finished,
    Failed(String),
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Completed,
    Failed(String),
    ReaderGone,
}

struct QueuedUtterance {
    channel: Channel,
    utterance: Utterance,
    queued_at: Instant,
}

pub type Source = Box<dyn FnOnce(Sender<AudioMessage>) + Send>;

pub struct ChannelInput {
    pub channel: Channel,
    pub source: Source,
    pub detector: Box<dyn SpeechDetector + Send>,
}

pub struct Session {
    pub emitter: Arc<Emitter>,
    pub switch: Arc<Switch>,
    pub deadline: Arc<Deadline>,
    voices: OnceLock<VoiceCommands>,
}

fn elapsed_ms(since: Instant) -> u64 {
    since.elapsed().as_millis() as u64
}

fn segment_channel(
    channel: Channel,
    messages: Receiver<AudioMessage>,
    detector: Box<dyn SpeechDetector + Send>,
    emitter: &Emitter,
    switch: &Switch,
    queue: &Sender<QueuedUtterance>,
) -> Result<(), String> {
    let mut segmenter = Segmenter::new(detector);
    let mut level = LevelMeter::default();
    let enqueue = |utterance| {
        let _ = queue.send(QueuedUtterance {
            channel,
            utterance,
            queued_at: Instant::now(),
        });
    };
    let mut stalled = 0;
    loop {
        let message = match messages.recv_timeout(STALL_CHECK) {
            Ok(message) => message,
            Err(RecvTimeoutError::Disconnected) => break,
            // Opening a device blocks for as long as security software asks the user for
            // permission, so a source that never answers must not hold back the stop.
            Err(RecvTimeoutError::Timeout) => match switch.get() {
                Mode::Stopping => break,
                Mode::Paused => continue,
                Mode::Listening => {
                    stalled += 1;
                    if stalled == STALL_CHECKS_BEFORE_WARNING {
                        emitter.emit(&Event::warning(
                            "device_waiting",
                            format!(
                                "{}: still waiting for the audio device; Windows or security software may be asking for permission",
                                channel.name()
                            ),
                        ));
                    }
                    continue;
                }
            },
        };
        stalled = 0;
        match message {
            AudioMessage::Samples(samples) => {
                if let Some(rms) = level.push(&samples, Instant::now()) {
                    emitter.emit(&Event::Level { channel, rms });
                }
                segmenter.push(&samples)?.into_iter().for_each(enqueue);
            }
            AudioMessage::Flush => segmenter.flush().into_iter().for_each(enqueue),
            AudioMessage::Seek(position) => segmenter.seek(position),
        }
    }
    segmenter.flush().into_iter().for_each(enqueue);
    Ok(())
}

fn transcribe_queue(
    queue: Receiver<QueuedUtterance>,
    transcriber: &mut dyn Transcriber,
    emitter: &Emitter,
    deadline: &Deadline,
    voices: Option<&VoiceQueue>,
) {
    let mut next_id = 1;
    let mut unfinished = 0;
    for item in queue {
        if deadline.passed() {
            unfinished += 1;
            continue;
        }
        let queue_ms = elapsed_ms(item.queued_at);
        let started = Instant::now();
        let result = transcriber.transcribe(&item.utterance.audio);
        let start_ms = samples_to_ms(item.utterance.start);
        let end_ms = samples_to_ms(item.utterance.end);
        match result {
            Ok(text) if text.trim().is_empty() => {}
            Ok(text) => {
                emitter.emit(&Event::Segment {
                    id: next_id,
                    channel: item.channel,
                    start_ms,
                    end_ms,
                    text: text.trim().to_string(),
                    stt_ms: elapsed_ms(started),
                    queue_ms,
                });
                if let Some(voices) = voices.filter(|_| item.channel == Channel::Others) {
                    let Utterance { start, end, audio } = item.utterance;
                    let speech = (end - start).saturating_sub(PRE_ROLL as u64);
                    voices.submit(next_id, speech as f32 / SAMPLE_RATE as f32, audio);
                }
                next_id += 1;
            }
            Err(_) if deadline.passed() => unfinished += 1,
            Err(error) => emitter.emit(&Event::warning(
                "transcription_failed",
                format!(
                    "{}: speech from {start_ms} ms to {end_ms} ms was not transcribed: {error}",
                    item.channel.name()
                ),
            )),
        }
    }
    if unfinished > 0 {
        emitter.emit(&Event::warning(
            "flush_timeout",
            format!("{unfinished} pending utterance(s) were not transcribed before the stop limit"),
        ));
    }
}

pub fn read_commands(input: impl BufRead, control: &Sender<Control>) {
    for line in input.lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let message = Command::parse(&line).map_or(Control::UnknownCommand, Control::Command);
        if control.send(message).is_err() {
            return;
        }
    }
    let _ = control.send(Control::Command(Command::Stop));
}

impl Session {
    pub fn new(emitter: Arc<Emitter>) -> Self {
        Session {
            emitter,
            switch: Arc::new(Switch::default()),
            deadline: Arc::new(Deadline::default()),
            voices: OnceLock::new(),
        }
    }

    pub fn start(
        &self,
        inputs: Vec<ChannelInput>,
        mut transcriber: Box<dyn Transcriber>,
        voices: Option<VoiceQueue>,
        control: &Sender<Control>,
    ) {
        if let Some(voices) = &voices {
            let _ = self.voices.set(voices.commands());
        }
        let (queue, queued) = channel();
        for input in inputs {
            let (audio, messages) = channel();
            let source = input.source;
            thread::spawn(move || source(audio));

            let emitter = self.emitter.clone();
            let queue = queue.clone();
            let switch = self.switch.clone();
            let control = control.clone();
            thread::spawn(move || {
                let result = segment_channel(
                    input.channel,
                    messages,
                    input.detector,
                    &emitter,
                    &switch,
                    &queue,
                );
                if let Err(error) = result {
                    let _ = control.send(Control::Failed(error));
                }
            });
        }

        let emitter = self.emitter.clone();
        let deadline = self.deadline.clone();
        let control = control.clone();
        thread::spawn(move || {
            transcribe_queue(
                queued,
                &mut *transcriber,
                &emitter,
                &deadline,
                voices.as_ref(),
            );
            drop(transcriber);
            if let Some(voices) = voices {
                voices.finish(&deadline);
            }
            let _ = control.send(Control::Finished);
        });
    }

    pub fn supervise(&self, control: &Receiver<Control>) -> Outcome {
        loop {
            match control.recv_timeout(SUPERVISE_INTERVAL) {
                Ok(Control::Command(Command::Pause)) => self.switch.set(Mode::Paused),
                Ok(Control::Command(Command::Resume)) => self.switch.set(Mode::Listening),
                Ok(Control::Command(Command::Stop)) => {
                    self.switch.set(Mode::Stopping);
                    self.deadline.start(FLUSH_LIMIT);
                }
                Ok(Control::Command(Command::Voice(command))) => {
                    if let Some(voices) = self.voices.get() {
                        voices.send(command);
                    }
                }
                Ok(Control::Command(Command::Ignored)) => {}
                Ok(Control::UnknownCommand) => self.emitter.emit(&Event::warning(
                    "unknown_command",
                    "expected pause, resume or stop",
                )),
                Ok(Control::Finished) => return Outcome::Completed,
                Ok(Control::Failed(error)) => return Outcome::Failed(error),
                Err(RecvTimeoutError::Disconnected) => {
                    return Outcome::Failed("control channel closed".into());
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            if self.emitter.is_broken() {
                return Outcome::ReaderGone;
            }
            if self.deadline.passed_by(ABORT_GRACE) {
                self.emitter.emit(&Event::warning(
                    "flush_timeout",
                    "pending audio was abandoned at the stop limit",
                ));
                return Outcome::Completed;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::testing::{self, Captured};
    use crate::protocol::VoiceCommand;
    use crate::voices::testing::voices;
    use std::io::Write;

    struct Loudness;

    impl SpeechDetector for Loudness {
        fn probability(&mut self, window: &[f32]) -> Result<f32, String> {
            if window[0] < 0.0 {
                return Err("detector broke".into());
            }
            Ok(window[0])
        }

        fn reset(&mut self) {}
    }

    struct FakeTranscriber {
        delay: Duration,
        results: Vec<Result<String, String>>,
    }

    impl Transcriber for FakeTranscriber {
        fn transcribe(&mut self, audio: &[f32]) -> Result<String, String> {
            thread::sleep(self.delay);
            if self.results.is_empty() {
                return Ok(format!(" {} samples ", audio.len()));
            }
            self.results.remove(0)
        }
    }

    fn transcriber(delay_ms: u64, results: Vec<Result<String, String>>) -> Box<FakeTranscriber> {
        Box::new(FakeTranscriber {
            delay: Duration::from_millis(delay_ms),
            results,
        })
    }

    fn turn() -> AudioMessage {
        AudioMessage::Samples([vec![0.9; 16_000], vec![0.0; 12_800]].concat())
    }

    fn input(channel: Channel, messages: Vec<AudioMessage>) -> ChannelInput {
        ChannelInput {
            channel,
            source: Box::new(move |output| {
                for message in messages {
                    output.send(message).unwrap();
                }
            }),
            detector: Box::new(Loudness),
        }
    }

    fn run(
        inputs: Vec<ChannelInput>,
        transcriber: Box<FakeTranscriber>,
        commands: &[Control],
    ) -> (Outcome, Captured) {
        let (emitter, captured) = testing::emitter();
        let session = Session::new(emitter);
        let (control, controls) = channel();
        session.start(inputs, transcriber, None, &control);
        for command in commands {
            if let Control::Command(command) = command {
                control.send(Control::Command(*command)).unwrap();
            }
        }
        (session.supervise(&controls), captured)
    }

    #[test]
    fn both_channels_share_one_queue_and_keep_their_labels() {
        let inputs = vec![
            input(Channel::Me, vec![turn(), turn()]),
            input(Channel::Others, vec![turn()]),
        ];
        let (outcome, captured) = run(inputs, transcriber(20, vec![]), &[]);
        assert_eq!(outcome, Outcome::Completed);
        let segments = captured.of_type("segment");
        assert_eq!(segments.len(), 3);
        let of = |name: &str| segments.iter().filter(|s| s["channel"] == name).count();
        assert_eq!((of("me"), of("others")), (2, 1));
        let ids: Vec<_> = segments.iter().map(|s| s["id"].as_u64().unwrap()).collect();
        assert_eq!(ids, [1, 2, 3]);
        assert!(segments[2]["queueMs"].as_u64().unwrap() >= 30);
        assert!(segments[0]["sttMs"].as_u64().unwrap() >= 20);
        assert!(!segments[0]["text"].as_str().unwrap().starts_with(' '));
    }

    #[test]
    fn only_others_lines_are_labelled_and_each_after_its_text() {
        let (emitter, captured) = testing::emitter();
        let session = Session::new(emitter);
        let (control, controls) = channel();
        let loud = || AudioMessage::Samples([vec![0.9; 64_000], vec![0.0; 12_800]].concat());
        let inputs = vec![
            input(Channel::Me, vec![loud()]),
            input(Channel::Others, vec![loud(), loud()]),
        ];
        let voices = voices(20, session.emitter.clone());
        session.start(inputs, transcriber(0, vec![]), Some(voices), &control);
        assert_eq!(session.supervise(&controls), Outcome::Completed);
        let events = captured.events();
        let position = |kind: &str, key: &str, id: &serde_json::Value| {
            events
                .iter()
                .position(|e| e["type"] == kind && e[key] == *id)
        };
        for segment in captured.of_type("segment") {
            let label = position("voice", "segmentId", &segment["id"]);
            if segment["channel"] == "others" {
                assert!(label > position("segment", "id", &segment["id"]));
            } else {
                assert_eq!(label, None);
            }
        }
        assert_eq!(captured.of_type("voice").len(), 2);
    }

    #[test]
    fn voice_commands_work_while_paused() {
        let (emitter, captured) = testing::emitter();
        let session = Session::new(emitter);
        let (control, controls) = channel();
        let (release, held) = channel::<()>();
        let loud = AudioMessage::Samples([vec![0.9; 64_000], vec![0.0; 12_800]].concat());
        let others = ChannelInput {
            channel: Channel::Others,
            source: Box::new(move |output| {
                output.send(loud).unwrap();
                let _ = held.recv();
            }),
            detector: Box::new(Loudness),
        };
        let voices = voices(0, session.emitter.clone());
        session.start(vec![others], transcriber(0, vec![]), Some(voices), &control);
        let user = captured.clone();
        let commands = thread::spawn(move || {
            let until = |kind: &str| {
                while user.of_type(kind).is_empty() {
                    thread::sleep(Duration::from_millis(5));
                }
            };
            until("voice");
            for command in [
                Command::Pause,
                Command::Ignored,
                Command::Voice(VoiceCommand::Split { segment: 1 }),
            ] {
                control.send(Control::Command(command)).unwrap();
            }
            until("voices");
            control.send(Control::Command(Command::Stop)).unwrap();
            drop(release);
        });
        assert_eq!(session.supervise(&controls), Outcome::Completed);
        commands.join().unwrap();
        assert_eq!(captured.of_type("voices")[0]["labels"][0][0], 1);
        assert!(captured.of_type("warning").is_empty());
    }

    #[test]
    fn an_open_utterance_is_flushed_at_the_end_and_on_pause() {
        let speech = || AudioMessage::Samples(vec![0.9; 16_000]);
        let messages = vec![
            speech(),
            AudioMessage::Flush,
            AudioMessage::Seek(160_000),
            speech(),
        ];
        let (_, captured) = run(
            vec![input(Channel::Me, messages)],
            transcriber(0, vec![]),
            &[],
        );
        let segments = captured.of_type("segment");
        assert_eq!(segments[0]["startMs"], 0);
        assert_eq!(segments[0]["endMs"], 1_000);
        assert_eq!(segments[1]["startMs"], 10_000);
        assert_eq!(segments[1]["endMs"], 11_000);
    }

    #[test]
    fn failed_speech_is_reported_and_empty_text_is_not_a_segment() {
        let results = vec![Err("code -7".into()), Ok("  ".into()), Ok("hello".into())];
        let (_, captured) = run(
            vec![input(Channel::Me, vec![turn(), turn(), turn()])],
            transcriber(0, results),
            &[],
        );
        let warnings = captured.of_type("warning");
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0]["code"], "transcription_failed");
        let segments = captured.of_type("segment");
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0]["text"], "hello");
        assert_eq!(segments[0]["id"], 1);
    }

    #[test]
    fn a_detector_failure_ends_the_session() {
        let broken = AudioMessage::Samples(vec![-1.0; 512]);
        let (emitter, _) = testing::emitter();
        let session = Session::new(emitter);
        let (control, controls) = channel();
        let hold = control.clone();
        let mut inputs = vec![input(Channel::Me, vec![broken])];
        inputs.push(ChannelInput {
            channel: Channel::Others,
            source: Box::new(move |_output| {
                let _hold = hold;
                thread::sleep(Duration::from_secs(1));
            }),
            detector: Box::new(Loudness),
        });
        session.start(inputs, transcriber(0, vec![]), None, &control);
        assert_eq!(
            session.supervise(&controls),
            Outcome::Failed("detector broke".into())
        );
    }

    #[test]
    fn a_blocked_device_warns_once_and_does_not_delay_the_stop() {
        let (emitter, captured) = testing::emitter();
        let session = Session::new(emitter);
        let (control, controls) = channel();
        let blocked = ChannelInput {
            channel: Channel::Others,
            source: Box::new(|_output| thread::sleep(Duration::from_secs(60))),
            detector: Box::new(Loudness),
        };
        session.start(vec![blocked], transcriber(0, vec![]), None, &control);
        let stop = thread::spawn(move || {
            thread::sleep(Duration::from_millis(3_000));
            control.send(Control::Command(Command::Stop)).unwrap();
            Instant::now()
        });
        assert_eq!(session.supervise(&controls), Outcome::Completed);
        assert!(stop.join().unwrap().elapsed() < Duration::from_secs(1));
        let warnings = captured.of_type("warning");
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0]["code"], "device_waiting");
    }

    #[test]
    fn utterances_left_after_the_deadline_are_counted() {
        let (emitter, captured) = testing::emitter();
        let deadline = Deadline::default();
        let (queue, queued) = channel();
        for _ in 0..3 {
            queue
                .send(QueuedUtterance {
                    channel: Channel::Me,
                    utterance: Utterance {
                        start: 0,
                        end: 1,
                        audio: vec![0.0],
                    },
                    queued_at: Instant::now(),
                })
                .unwrap();
        }
        drop(queue);
        deadline.start(Duration::from_millis(10));
        let mut slow = transcriber(30, vec![Err("aborted".into())]);
        transcribe_queue(queued, &mut *slow, &emitter, &deadline, None);
        let warnings = captured.of_type("warning");
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0]["code"], "flush_timeout");
        assert!(warnings[0]["message"].as_str().unwrap().starts_with("3 "));
    }

    #[test]
    fn stop_never_waits_longer_than_the_limit() {
        let (emitter, captured) = testing::emitter();
        let session = Session::new(emitter);
        session.deadline.start(Duration::ZERO);
        let (_control, controls) = channel();
        let started = Instant::now();
        assert_eq!(session.supervise(&controls), Outcome::Completed);
        assert!(started.elapsed() < ABORT_GRACE * 2);
        assert_eq!(captured.of_type("warning")[0]["code"], "flush_timeout");
    }

    #[test]
    fn commands_drive_the_capture_switch() {
        let (emitter, captured) = testing::emitter();
        let session = Session::new(emitter);
        let (control, controls) = channel();
        for message in [
            Control::Command(Command::Pause),
            Control::UnknownCommand,
            Control::Finished,
        ] {
            control.send(message).unwrap();
        }
        assert_eq!(session.supervise(&controls), Outcome::Completed);
        assert_eq!(session.switch.get(), Mode::Paused);
        assert_eq!(captured.of_type("warning")[0]["code"], "unknown_command");

        control.send(Control::Command(Command::Resume)).unwrap();
        control.send(Control::Finished).unwrap();
        session.supervise(&controls);
        assert_eq!(session.switch.get(), Mode::Listening);

        control.send(Control::Command(Command::Stop)).unwrap();
        control.send(Control::Finished).unwrap();
        session.supervise(&controls);
        assert_eq!(session.switch.get(), Mode::Stopping);
        assert!(session.deadline.0.get().is_some());
    }

    #[test]
    fn the_session_ends_when_nobody_reads_the_output() {
        struct ClosedPipe;
        impl Write for ClosedPipe {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let session = Session::new(Arc::new(Emitter::new(Box::new(ClosedPipe))));
        session.emitter.emit(&Event::Stopped);
        let (_control, controls) = channel();
        assert_eq!(session.supervise(&controls), Outcome::ReaderGone);
    }

    #[test]
    fn end_of_input_means_stop() {
        let (control, controls) = channel();
        read_commands(&b"pause\n\nwhat\nresume\n"[..], &control);
        drop(control);
        let received: Vec<_> = controls.into_iter().collect();
        assert_eq!(
            received,
            [
                Control::Command(Command::Pause),
                Control::UnknownCommand,
                Control::Command(Command::Resume),
                Control::Command(Command::Stop),
            ]
        );
    }
}
