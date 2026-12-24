use crate::audio::SAMPLE_RATE;
use crate::grouping::{Change, Tracker};
use crate::protocol::{Emitter, Event, VoiceCommand};
use crate::session::Deadline;
use std::cell::Cell;
use std::collections::VecDeque;
use std::io::Write;
use std::os::windows::io::AsRawHandle;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Threading::{
    SetThreadPriority, THREAD_PRIORITY, THREAD_PRIORITY_LOWEST, THREAD_PRIORITY_NORMAL,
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
    // None when there was no room for it: its label has already gone out.
    audio: Option<Vec<f32>>,
}

enum Job {
    Line(Line),
    Command(VoiceCommand),
    End,
}

pub struct VoiceQueue {
    thread: JoinHandle<()>,
    jobs: Sender<Job>,
    waiting: Arc<AtomicUsize>,
    finished: Receiver<()>,
    cutoff: Arc<OnceLock<Instant>>,
    emitter: Arc<Emitter>,
}

#[derive(Clone)]
pub struct VoiceCommands(Sender<Job>);

impl VoiceCommands {
    pub fn send(&self, command: VoiceCommand) {
        let _ = self.0.send(Job::Command(command));
    }
}

thread_local! {
    static CONTAINED: Cell<bool> = const { Cell::new(false) };
}

/// A panic on this thread ends the voices only, never the engine.
pub fn contained() -> bool {
    CONTAINED.get()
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

fn prioritise(thread: &JoinHandle<()>, priority: THREAD_PRIORITY) {
    let _ = unsafe { SetThreadPriority(HANDLE(thread.as_raw_handle()), priority) };
}

// Lines and their voice prints live only here and are dropped with the thread.
struct Worker<'a> {
    embedder: Option<Box<dyn Embed>>,
    tracker: Tracker,
    failures: u32,
    broken: bool,
    cutoff: &'a OnceLock<Instant>,
    emitter: &'a Emitter,
}

impl Worker<'_> {
    // Nothing a panic left half done is used again.
    fn contain<T>(&mut self, work: impl FnOnce(&mut Self) -> T) -> Option<T> {
        if self.broken {
            return None;
        }
        let done = catch_unwind(AssertUnwindSafe(|| work(self))).ok();
        if done.is_none() {
            self.broken = true;
            self.embedder = None;
            unavailable(self.emitter, "the voice analysis stopped unexpectedly");
        }
        done
    }

    fn embed(&mut self, audio: &[f32]) -> Vec<f32> {
        let late = self.cutoff.get().is_some_and(|at| Instant::now() >= *at);
        let Some(embedder) = self.embedder.as_mut().filter(|_| !late) else {
            return Vec::new();
        };
        match embedder.embed(audio) {
            Ok(embedding) => {
                self.failures = 0;
                embedding
            }
            Err(error) => {
                let _ = writeln!(std::io::stderr(), "voice: {error}");
                self.failures += 1;
                if self.failures == FAILURES_BEFORE_GIVING_UP {
                    unavailable(self.emitter, "the voice model keeps failing");
                    self.embedder = None;
                }
                Vec::new()
            }
        }
    }

    fn line(&mut self, line: Line) {
        let added = self.contain(|worker| {
            let embedding = line
                .audio
                .as_deref()
                .map_or_else(Vec::new, |audio| worker.embed(audio));
            worker.tracker.add(line.segment, line.seconds, embedding)
        });
        let (voice, changes) = added.map_or((None, Vec::new()), |a| (a.voice, a.changes));
        if line.audio.is_some() {
            label(self.emitter, line.segment, voice);
        }
        regrouped(self.emitter, changes);
    }

    fn command(&mut self, command: VoiceCommand) {
        match (self.contain(|w| w.tracker.apply(command)), command) {
            (Some(changes), _) => regrouped(self.emitter, changes),
            (None, VoiceCommand::Split { segment }) => {
                regrouped(self.emitter, vec![(segment, None)]);
            }
            (None, _) => {}
        }
    }
}

#[derive(Default)]
struct Pending {
    lines: VecDeque<Line>,
    commands: VecDeque<VoiceCommand>,
    ended: bool,
}

impl Pending {
    fn take(&mut self, job: Job) {
        match job {
            Job::End => self.ended = true,
            _ if self.ended => {}
            Job::Line(line) => self.lines.push_back(line),
            Job::Command(command) => self.commands.push_back(command),
        }
    }

    // Commands go first, unless the next one is about a line still waiting.
    fn ready_command(&mut self) -> Option<VoiceCommand> {
        let waits = self
            .commands
            .front()?
            .segment()
            .is_some_and(|segment| self.lines.iter().any(|line| line.segment == segment));
        if waits {
            return None;
        }
        self.commands.pop_front()
    }
}

fn work(
    jobs: Receiver<Job>,
    load: LoadEmbedder,
    waiting: &AtomicUsize,
    cutoff: &OnceLock<Instant>,
    emitter: &Emitter,
    _finished: Sender<()>,
) {
    let mut worker = Worker {
        embedder: None,
        tracker: Tracker::default(),
        failures: 0,
        broken: false,
        cutoff,
        emitter,
    };
    let loaded = worker.contain(|_| load());
    match loaded {
        Some(Ok(embedder)) => worker.embedder = Some(embedder),
        Some(Err(error)) => unavailable(emitter, &error),
        None => {}
    }
    let mut pending = Pending::default();
    loop {
        if pending.lines.is_empty() && pending.commands.is_empty() && !pending.ended {
            match jobs.recv() {
                Ok(job) => pending.take(job),
                Err(_) => break,
            }
        }
        while let Ok(job) = jobs.try_recv() {
            pending.take(job);
        }
        if let Some(command) = pending.ready_command() {
            worker.command(command);
        } else if let Some(line) = pending.lines.pop_front() {
            if line.audio.is_some() {
                waiting.fetch_sub(1, Ordering::SeqCst);
            }
            worker.line(line);
        } else if pending.ended {
            break;
        }
    }
    let last = worker.contain(|w| w.tracker.finish());
    regrouped(emitter, last.unwrap_or_default());
}

impl VoiceQueue {
    pub fn start(load: LoadEmbedder, emitter: Arc<Emitter>) -> Self {
        let (jobs, queued) = channel();
        let (done, finished) = channel();
        let waiting = Arc::new(AtomicUsize::new(0));
        let cutoff = Arc::new(OnceLock::new());
        let (count, late, output) = (waiting.clone(), cutoff.clone(), emitter.clone());
        let thread = thread::spawn(move || {
            CONTAINED.set(true);
            work(queued, load, &count, &late, &output, done);
        });
        prioritise(&thread, THREAD_PRIORITY_LOWEST);
        VoiceQueue {
            thread,
            jobs,
            waiting,
            finished,
            cutoff,
            emitter,
        }
    }

    pub fn commands(&self) -> VoiceCommands {
        VoiceCommands(self.jobs.clone())
    }

    pub fn submit(&self, segment: u64, seconds: f32, mut audio: Vec<f32>) {
        let room = self.waiting.load(Ordering::SeqCst) < QUEUE;
        let audio = room.then(|| {
            self.waiting.fetch_add(1, Ordering::SeqCst);
            audio.truncate(MAX_EMBEDDED);
            audio.shrink_to_fit();
            audio
        });
        let line = Line {
            segment,
            seconds,
            audio,
        };
        if self.jobs.send(Job::Line(line)).is_err() || !room {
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
        // With nothing left to transcribe, a busy machine must not starve the last labels.
        prioritise(&self.thread, THREAD_PRIORITY_NORMAL);
        let _ = self.jobs.send(Job::End);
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

    fn regroupings(captured: &Captured) -> Vec<Value> {
        captured
            .of_type("voices")
            .iter()
            .map(|event| event["labels"].clone())
            .collect()
    }

    fn split(queue: &VoiceQueue, segment: u64) {
        queue.commands().send(VoiceCommand::Split { segment });
    }

    #[test]
    fn a_command_waits_for_the_line_it_names() {
        let (emitter, captured) = testing::emitter();
        let queue = voices(50, emitter);
        for segment in 1..=3 {
            queue.submit(segment, 4.0, said(0.1));
        }
        split(&queue, 3);
        queue
            .commands()
            .send(VoiceCommand::Join { from: 2, into: 1 });
        queue.finish(&Deadline::default());
        assert_eq!(
            labels(&captured),
            [(1, json!(1)), (2, json!(1)), (3, json!(1))]
        );
        assert_eq!(regroupings(&captured), [json!([[3, 2]]), json!([[3, 1]])]);
    }

    #[test]
    fn a_split_is_answered_even_without_a_voice_to_give() {
        let (emitter, captured) = testing::emitter();
        let queue = VoiceQueue::start(Box::new(|| Err("no model".into())), emitter);
        queue.submit(1, 4.0, said(0.1));
        split(&queue, 1);
        split(&queue, 8);
        queue.finish(&Deadline::default());
        assert_eq!(regroupings(&captured), [json!([[1, null]])]);
    }

    #[test]
    fn a_dropped_line_is_still_known_to_commands() {
        let (emitter, captured) = testing::emitter();
        let queue = voices(100, emitter);
        let last = QUEUE as u64 + 8;
        for segment in 0..=last {
            queue.submit(segment, 4.0, said(0.1));
        }
        split(&queue, last);
        let deadline = Deadline::default();
        deadline.start(Duration::from_secs(5));
        queue.finish(&deadline);
        assert!(regroupings(&captured).contains(&json!([[last, null]])));
        assert_eq!(labels(&captured).len() as u64, last + 1);
    }

    #[test]
    fn a_panic_ends_the_voices_and_nothing_else() {
        struct Panics;
        impl Embed for Panics {
            fn embed(&mut self, audio: &[f32]) -> Result<Vec<f32>, String> {
                assert!(audio[0] < 0.5, "voice analysis broke");
                Ok(vec![1.0; 16])
            }
        }
        let (emitter, captured) = testing::emitter();
        let queue = VoiceQueue::start(Box::new(|| Ok(Box::new(Panics))), emitter);
        for (segment, speaker) in [(1, 0.1), (2, 0.9), (3, 0.1)] {
            queue.submit(segment, 4.0, said(speaker));
        }
        split(&queue, 3);
        queue.finish(&Deadline::default());
        assert_eq!(
            labels(&captured),
            [(1, json!(1)), (2, Value::Null), (3, Value::Null)]
        );
        assert_eq!(regroupings(&captured), [json!([[3, null]])]);
        let warnings = captured.of_type("warning");
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0]["code"], "voices_unavailable");
        assert!(captured.of_type("error").is_empty());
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
