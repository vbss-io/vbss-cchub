use serde_json::{json, Value};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Channel {
    Me,
    Others,
}

impl Channel {
    pub fn name(self) -> &'static str {
        match self {
            Channel::Me => "me",
            Channel::Others => "others",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Command {
    Pause,
    Resume,
    Stop,
    Voice(VoiceCommand),
    Ignored,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum VoiceCommand {
    Keep { voice: u32 },
    Join { from: u32, into: u32 },
    Line { segment: u64, voice: u32 },
    Split { segment: u64 },
}

impl VoiceCommand {
    pub fn segment(self) -> Option<u64> {
        match self {
            VoiceCommand::Line { segment, .. } | VoiceCommand::Split { segment } => Some(segment),
            VoiceCommand::Keep { .. } | VoiceCommand::Join { .. } => None,
        }
    }

    fn parse(verb: &str, arguments: &[&str]) -> Option<Self> {
        let voice = |text: &str| text.parse::<u32>().ok().filter(|voice| *voice > 0);
        let segment = |text: &str| text.parse::<u64>().ok();
        match (verb, arguments) {
            ("keep", [kept]) => Some(VoiceCommand::Keep {
                voice: voice(kept)?,
            }),
            ("join", [from, into]) => Some(VoiceCommand::Join {
                from: voice(from)?,
                into: voice(into)?,
            }),
            ("line", [line, spoken]) => Some(VoiceCommand::Line {
                segment: segment(line)?,
                voice: voice(spoken)?,
            }),
            ("split", [line]) => Some(VoiceCommand::Split {
                segment: segment(line)?,
            }),
            _ => None,
        }
    }
}

impl Command {
    pub fn parse(line: &str) -> Option<Self> {
        match line.trim() {
            "pause" => Some(Command::Pause),
            "resume" => Some(Command::Resume),
            "stop" => Some(Command::Stop),
            other => {
                let mut words = other.split_whitespace();
                let verb = words.next()?;
                if !["keep", "join", "line", "split"].contains(&verb) {
                    return None;
                }
                let arguments: Vec<&str> = words.collect();
                Some(VoiceCommand::parse(verb, &arguments).map_or(Command::Ignored, Command::Voice))
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Ready {
        load_ms: u64,
    },
    Level {
        channel: Channel,
        rms: f32,
    },
    Segment {
        id: u64,
        channel: Channel,
        start_ms: u64,
        end_ms: u64,
        text: String,
        stt_ms: u64,
        queue_ms: u64,
    },
    Voice {
        segment: u64,
        voice: Option<u32>,
    },
    Voices {
        labels: Vec<(u64, Option<u32>)>,
    },
    Warning {
        code: &'static str,
        message: String,
    },
    Error {
        code: &'static str,
        message: String,
    },
    Stopped,
}

impl Event {
    pub fn warning(code: &'static str, message: impl Into<String>) -> Self {
        Event::Warning {
            code,
            message: message.into(),
        }
    }

    fn to_json(&self) -> Value {
        match self {
            Event::Ready { load_ms } => json!({"type": "ready", "loadMs": load_ms}),
            Event::Level { channel, rms } => json!({
                "type": "level",
                "channel": channel.name(),
                "rms": (f64::from(*rms).clamp(0.0, 1.0) * 10_000.0).round() / 10_000.0,
            }),
            Event::Segment {
                id,
                channel,
                start_ms,
                end_ms,
                text,
                stt_ms,
                queue_ms,
            } => json!({
                "type": "segment",
                "id": id,
                "channel": channel.name(),
                "startMs": start_ms,
                "endMs": end_ms,
                "text": text,
                "sttMs": stt_ms,
                "queueMs": queue_ms,
            }),
            Event::Voice { segment, voice } => {
                json!({"type": "voice", "segmentId": segment, "voice": voice})
            }
            Event::Voices { labels } => json!({"type": "voices", "labels": labels}),
            Event::Warning { code, message } => {
                json!({"type": "warning", "code": code, "message": message})
            }
            Event::Error { code, message } => {
                json!({"type": "error", "code": code, "message": message})
            }
            Event::Stopped => json!({"type": "stopped"}),
        }
    }
}

pub struct Emitter {
    out: Mutex<Box<dyn Write + Send>>,
    stopped: AtomicBool,
    broken: AtomicBool,
}

impl Emitter {
    pub fn new(out: Box<dyn Write + Send>) -> Self {
        Emitter {
            out: Mutex::new(out),
            stopped: AtomicBool::new(false),
            broken: AtomicBool::new(false),
        }
    }

    pub fn emit(&self, event: &Event) {
        let line = format!("{}\n", event.to_json());
        let mut out = self.out.lock().unwrap_or_else(|e| e.into_inner());
        // Nothing may follow "stopped", not even from a thread the stop gave up on.
        if self.stopped.load(Ordering::Relaxed) {
            return;
        }
        if *event == Event::Stopped {
            self.stopped.store(true, Ordering::Relaxed);
        }
        if out
            .write_all(line.as_bytes())
            .and_then(|()| out.flush())
            .is_err()
        {
            self.broken.store(true, Ordering::Relaxed);
        }
    }

    pub fn is_broken(&self) -> bool {
        self.broken.load(Ordering::Relaxed)
    }
}

#[cfg(test)]
pub mod testing {
    use super::*;
    use std::sync::Arc;

    #[derive(Clone, Default)]
    pub struct Captured(Arc<Mutex<Vec<u8>>>);

    impl Write for Captured {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().write(buf)
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl Captured {
        pub fn events(&self) -> Vec<Value> {
            String::from_utf8(self.0.lock().unwrap().clone())
                .unwrap()
                .lines()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect()
        }

        pub fn of_type(&self, kind: &str) -> Vec<Value> {
            self.events()
                .into_iter()
                .filter(|event| event["type"] == kind)
                .collect()
        }
    }

    pub fn emitter() -> (Arc<Emitter>, Captured) {
        let captured = Captured::default();
        (Arc::new(Emitter::new(Box::new(captured.clone()))), captured)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct ClosedPipe;

    impl Write for ClosedPipe {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::ErrorKind::BrokenPipe.into())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn parses_known_commands_only() {
        assert_eq!(Command::parse("pause\r\n"), Some(Command::Pause));
        assert_eq!(Command::parse(" resume "), Some(Command::Resume));
        assert_eq!(Command::parse("stop"), Some(Command::Stop));
        assert_eq!(Command::parse("STOP"), None);
        assert_eq!(Command::parse(""), None);
    }

    #[test]
    fn parses_the_voice_commands_and_ignores_bad_ones() {
        let voice = |command| Some(Command::Voice(command));
        assert_eq!(
            Command::parse("keep 3\r\n"),
            voice(VoiceCommand::Keep { voice: 3 })
        );
        assert_eq!(
            Command::parse("join 2 1"),
            voice(VoiceCommand::Join { from: 2, into: 1 })
        );
        assert_eq!(
            Command::parse("line 40 2"),
            voice(VoiceCommand::Line {
                segment: 40,
                voice: 2
            })
        );
        assert_eq!(
            Command::parse(" split 7 "),
            voice(VoiceCommand::Split { segment: 7 })
        );
        for bad in [
            "keep",
            "keep 0",
            "keep -1",
            "keep 1 2",
            "join 1",
            "line 4",
            "line x 1",
            "split 99999999999999999999",
        ] {
            assert_eq!(Command::parse(bad), Some(Command::Ignored), "{bad}");
        }
        assert_eq!(Command::parse("merge 1 2"), None);
        assert_eq!(VoiceCommand::Split { segment: 7 }.segment(), Some(7));
        assert_eq!(VoiceCommand::Keep { voice: 7 }.segment(), None);
    }

    #[test]
    fn writes_one_json_object_per_line() {
        let (emitter, captured) = testing::emitter();
        emitter.emit(&Event::Ready { load_ms: 12 });
        emitter.emit(&Event::Level {
            channel: Channel::Me,
            rms: 0.123_456,
        });
        emitter.emit(&Event::Segment {
            id: 3,
            channel: Channel::Others,
            start_ms: 100,
            end_ms: 900,
            text: "line \"one\"\nline two".into(),
            stt_ms: 40,
            queue_ms: 5,
        });
        emitter.emit(&Event::Voice {
            segment: 3,
            voice: Some(1),
        });
        emitter.emit(&Event::Voice {
            segment: 4,
            voice: None,
        });
        emitter.emit(&Event::Voices {
            labels: vec![(1, Some(2)), (3, None)],
        });
        emitter.emit(&Event::warning("device_lost", "gone"));
        emitter.emit(&Event::Error {
            code: "usage",
            message: "bad".into(),
        });
        emitter.emit(&Event::Stopped);
        emitter.emit(&Event::Voice {
            segment: 9,
            voice: None,
        });

        assert_eq!(
            captured.events(),
            vec![
                json!({"type": "ready", "loadMs": 12}),
                json!({"type": "level", "channel": "me", "rms": 0.1235}),
                json!({"type": "segment", "id": 3, "channel": "others", "startMs": 100,
                    "endMs": 900, "text": "line \"one\"\nline two", "sttMs": 40, "queueMs": 5}),
                json!({"type": "voice", "segmentId": 3, "voice": 1}),
                json!({"type": "voice", "segmentId": 4, "voice": null}),
                json!({"type": "voices", "labels": [[1, 2], [3, null]]}),
                json!({"type": "warning", "code": "device_lost", "message": "gone"}),
                json!({"type": "error", "code": "usage", "message": "bad"}),
                json!({"type": "stopped"}),
            ]
        );
        assert!(!emitter.is_broken());
    }

    #[test]
    fn remembers_that_the_reader_is_gone() {
        let emitter = Emitter::new(Box::new(ClosedPipe));
        emitter.emit(&Event::Stopped);
        assert!(emitter.is_broken());
    }
}
