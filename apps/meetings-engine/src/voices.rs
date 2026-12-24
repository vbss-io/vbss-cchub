use crate::audio::SAMPLE_RATE;
use crate::grouping::{Change, Tracker};
use crate::protocol::{Emitter, Event};
use crate::session::Deadline;
use std::io::Write;
use std::sync::mpsc::{channel, sync_channel, Receiver, Sender, SyncSender};
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use windows::Win32::System::Threading::{
    GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_LOWEST,
};

const MAX_EMBEDDED: usize = SAMPLE_RATE * 6;
const QUEUE: usize = 32;
const FAILURES_BEFORE_GIVING_UP: u32 = 3;
const STOP_BUDGET: Duration = Duration::from_millis(500);
const STOP_WAIT: Duration = Duration::from_secs(2);
const NO_STOP_WAIT: Duration = Duration::from_secs(5);

pub trait Embed {
    fn embed(&mut self, audio: &[f32]) -> Result<Vec<f32>, String>;
}

pub type LoadEmbedder = Box<dyn FnOnce() -> Result<Box<dyn Embed>, String> + Send>;

struct Line {
    segment: u64,
    seconds: f32,
    audio: Vec<f32>,
}

pub struct VoiceQueue {
    lines: SyncSender<Line>,
    finished: Receiver<()>,
    cutoff: Arc<OnceLock<Instant>>,
    emitter: Arc<Emitter>,
}

pub fn unavailable(emitter: &Emitter, reason: &str) {
    emitter.emit(&Event::warning(
        "voices_unavailable",
        format!("voices are not told apart: {reason}"),
    ));
}

fn label(emitter: &Emitter, segment: u64, voice: Option<u32>) {
    emitter.emit(&Event::Voice { segment, voice });
}

fn regrouped(emitter: &Emitter, labels: Vec<Change>) {
    if !labels.is_empty() {
        emitter.emit(&Event::Voices { labels });
    }
}

// Lines and their voice prints live only here and are dropped with the thread.
fn work(
    lines: Receiver<Line>,
    load: LoadEmbedder,
    cutoff: &OnceLock<Instant>,
    emitter: &Emitter,
    _finished: Sender<()>,
) {
    let mut embedder = load().map_err(|error| unavailable(emitter, &error)).ok();
    let mut tracker = Tracker::default();
    let mut failures = 0;
    for line in lines {
        let late = cutoff.get().is_some_and(|at| Instant::now() >= *at);
        let result = embedder
            .as_mut()
            .filter(|_| !late)
            .map(|embedder| embedder.embed(&line.audio));
        match result {
            Some(Ok(embedding)) => {
                failures = 0;
                let added = tracker.add(line.segment, line.seconds, embedding);
                label(emitter, line.segment, added.voice);
                regrouped(emitter, added.changes);
            }
            Some(Err(error)) => {
                let _ = writeln!(std::io::stderr(), "voice: {error}");
                label(emitter, line.segment, None);
                failures += 1;
                if failures == FAILURES_BEFORE_GIVING_UP {
                    unavailable(emitter, "the voice model keeps failing");
                    embedder = None;
                }
            }
            None => label(emitter, line.segment, None),
        }
    }
    regrouped(emitter, tracker.finish());
}

impl VoiceQueue {
    pub fn start(load: LoadEmbedder, emitter: Arc<Emitter>) -> Self {
        let (lines, queued) = sync_channel(QUEUE);
        let (done, finished) = channel();
        let cutoff = Arc::new(OnceLock::new());
        let (late, output) = (cutoff.clone(), emitter.clone());
        thread::spawn(move || {
            let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_LOWEST) };
            work(queued, load, &late, &output, done);
        });
        VoiceQueue {
            lines,
            finished,
            cutoff,
            emitter,
        }
    }

    pub fn submit(&self, segment: u64, seconds: f32, mut audio: Vec<f32>) {
        audio.truncate(MAX_EMBEDDED);
        audio.shrink_to_fit();
        let line = Line {
            segment,
            seconds,
            audio,
        };
        if self.lines.try_send(line).is_err() {
            label(&self.emitter, segment, None);
        }
    }

    pub fn finish(self, deadline: &Deadline) {
        let wait = match deadline.remaining() {
            Some(left) => {
                self.cutoff
                    .get_or_init(|| Instant::now() + left.min(STOP_BUDGET));
                if left.is_zero() {
                    STOP_BUDGET
                } else {
                    (left + STOP_BUDGET).min(STOP_WAIT)
                }
            }
            None => NO_STOP_WAIT,
        };
        drop(self.lines);
        let _ = self.finished.recv_timeout(wait);
    }
}

#[cfg(test)]
pub mod testing {
    use super::*;

    pub struct FakeEmbedder {
        pub delay: Duration,
    }

    impl Embed for FakeEmbedder {
        fn embed(&mut self, audio: &[f32]) -> Result<Vec<f32>, String> {
            thread::sleep(self.delay);
            let first = audio.first().copied().unwrap_or(-1.0);
            if first < 0.0 {
                return Err("broken".into());
            }
            let mut vector = vec![0.0; 16];
            vector[(first * 10.0).round() as usize] = 1.0;
            Ok(vector)
        }
    }

    pub fn voices(delay_ms: u64, emitter: Arc<Emitter>) -> VoiceQueue {
        let delay = Duration::from_millis(delay_ms);
        VoiceQueue::start(
            Box::new(move || Ok(Box::new(FakeEmbedder { delay }))),
            emitter,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::testing::voices;
    use super::*;
    use crate::protocol::testing::{self, Captured};
    use serde_json::{json, Value};

    fn said(speaker: f32) -> Vec<f32> {
        vec![speaker; 100]
    }

    fn labels(captured: &Captured) -> Vec<(u64, Value)> {
        let mut labels: Vec<_> = captured
            .of_type("voice")
            .iter()
            .map(|event| (event["segmentId"].as_u64().unwrap(), event["voice"].clone()))
            .collect();
        labels.sort_by_key(|(segment, _)| *segment);
        labels
    }

    #[test]
    fn every_line_gets_one_label_and_the_end_sends_what_changed() {
        let (emitter, captured) = testing::emitter();
        let queue = voices(0, emitter);
        queue.submit(1, 1.8, said(0.1));
        queue.submit(2, 4.0, said(0.1));
        queue.submit(3, 4.0, said(0.1));
        queue.submit(4, 4.0, said(0.2));
        queue.finish(&Deadline::default());
        assert_eq!(
            labels(&captured),
            [
                (1, Value::Null),
                (2, json!(1)),
                (3, json!(1)),
                (4, json!(2))
            ]
        );
        let changes = captured.of_type("voices");
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0]["labels"], json!([[1, 1]]));
    }

    #[test]
    fn a_model_that_cannot_load_warns_once_and_labels_nothing() {
        let (emitter, captured) = testing::emitter();
        let queue = VoiceQueue::start(Box::new(|| Err("no model".into())), emitter);
        queue.submit(1, 4.0, said(0.1));
        queue.submit(2, 4.0, said(0.1));
        queue.finish(&Deadline::default());
        assert_eq!(labels(&captured), [(1, Value::Null), (2, Value::Null)]);
        let warnings = captured.of_type("warning");
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0]["code"], "voices_unavailable");
    }

    #[test]
    fn repeated_failures_stop_the_feature_with_one_warning() {
        let (emitter, captured) = testing::emitter();
        let queue = voices(0, emitter);
        let speakers = [0.1, -1.0, -1.0, 0.1, -1.0, -1.0, -1.0, 0.1];
        for (segment, speaker) in speakers.into_iter().enumerate() {
            queue.submit(segment as u64, 4.0, said(speaker));
        }
        queue.finish(&Deadline::default());
        let labelled: Vec<_> = labels(&captured).into_iter().map(|(_, v)| v).collect();
        let null = Value::Null;
        assert_eq!(
            labelled,
            [
                json!(1),
                null.clone(),
                null.clone(),
                json!(1),
                null.clone(),
                null.clone(),
                null.clone(),
                null
            ]
        );
        assert_eq!(captured.of_type("warning").len(), 1);
    }

    #[test]
    fn a_full_queue_drops_labels_without_blocking_and_stop_does_not_wait_for_it() {
        let (emitter, captured) = testing::emitter();
        let queue = voices(200, emitter);
        let count = QUEUE as u64 * 2;
        let started = Instant::now();
        for segment in 0..count {
            queue.submit(segment, 4.0, said(0.1));
        }
        assert!(started.elapsed() < Duration::from_millis(100));
        let deadline = Deadline::default();
        deadline.start(Duration::from_secs(5));
        let stopping = Instant::now();
        queue.finish(&deadline);
        assert!(stopping.elapsed() < STOP_BUDGET + Duration::from_millis(400));
        let labelled = labels(&captured);
        assert_eq!(labelled.len() as u64, count);
        assert!(labelled.iter().filter(|(_, v)| !v.is_null()).count() < 6);
    }

    #[test]
    fn a_stuck_voice_thread_is_abandoned() {
        let (emitter, _) = testing::emitter();
        let queue = voices(60_000, emitter);
        queue.submit(1, 4.0, said(0.1));
        let deadline = Deadline::default();
        deadline.start(Duration::ZERO);
        let stopping = Instant::now();
        queue.finish(&deadline);
        assert!(stopping.elapsed() < STOP_BUDGET * 2);
    }

    #[test]
    fn only_the_first_seconds_of_a_line_are_kept() {
        struct Length;
        impl Embed for Length {
            fn embed(&mut self, audio: &[f32]) -> Result<Vec<f32>, String> {
                assert_eq!(audio.len(), MAX_EMBEDDED);
                Ok(vec![1.0])
            }
        }
        let (emitter, captured) = testing::emitter();
        let queue = VoiceQueue::start(Box::new(|| Ok(Box::new(Length))), emitter);
        queue.submit(1, 12.0, vec![0.0; SAMPLE_RATE * 12]);
        queue.finish(&Deadline::default());
        assert_eq!(labels(&captured), [(1, json!(1))]);
    }
}
