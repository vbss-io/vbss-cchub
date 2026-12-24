use crate::audio::SAMPLE_RATE;
use std::mem;

pub const WINDOW: usize = 512;
const SPEECH_ON: f32 = 0.5;
const SPEECH_OFF: f32 = 0.35;
pub const PRE_ROLL: usize = SAMPLE_RATE * 200 / 1_000;
const TAIL: usize = SAMPLE_RATE * 200 / 1_000;
const END_SILENCE: usize = SAMPLE_RATE * 600 / 1_000;
const MIN_SPEECH: usize = SAMPLE_RATE * 250 / 1_000;
const MAX_UTTERANCE: usize = SAMPLE_RATE * 12;
const SPLIT_SEARCH_WINDOWS: usize = SAMPLE_RATE * 2 / WINDOW;

pub trait SpeechDetector {
    fn probability(&mut self, window: &[f32]) -> Result<f32, String>;
    fn reset(&mut self);
}

impl<T: SpeechDetector + ?Sized> SpeechDetector for Box<T> {
    fn probability(&mut self, window: &[f32]) -> Result<f32, String> {
        (**self).probability(window)
    }

    fn reset(&mut self) {
        (**self).reset();
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Utterance {
    pub start: u64,
    pub end: u64,
    pub audio: Vec<f32>,
}

struct Frame {
    energy: f32,
    speech: bool,
}

struct Active {
    start: u64,
    lead: usize,
    audio: Vec<f32>,
    frames: Vec<Frame>,
    silence: usize,
    continued: bool,
}

impl Active {
    fn speech_samples(&self) -> usize {
        self.frames.iter().filter(|frame| frame.speech).count() * WINDOW
    }

    fn is_relevant(&self) -> bool {
        let speech = self.speech_samples();
        speech >= MIN_SPEECH || (self.continued && speech > 0)
    }

    fn split(&mut self) -> Utterance {
        let first = self.frames.len().saturating_sub(SPLIT_SEARCH_WINDOWS);
        let quietest = (first..self.frames.len())
            .min_by(|&a, &b| self.frames[a].energy.total_cmp(&self.frames[b].energy))
            .unwrap_or(0);
        let kept = quietest + 1;
        let cut = self.lead + kept * WINDOW;
        let trailing = self.frames[..kept]
            .iter()
            .rev()
            .take_while(|frame| !frame.speech)
            .count()
            * WINDOW;

        let rest = self.audio.split_off(cut);
        self.frames.drain(..kept);
        let utterance = Utterance {
            start: self.start,
            end: self.start + (cut - trailing) as u64,
            audio: mem::replace(&mut self.audio, rest),
        };
        self.start += cut as u64;
        self.lead = 0;
        self.silence = self.silence.min(self.audio.len());
        self.continued = true;
        utterance
    }
}

pub struct Segmenter<D> {
    detector: D,
    position: u64,
    pending: Vec<f32>,
    pre_roll: Vec<f32>,
    active: Option<Active>,
}

impl<D: SpeechDetector> Segmenter<D> {
    pub fn new(detector: D) -> Self {
        Segmenter {
            detector,
            position: 0,
            pending: Vec::new(),
            pre_roll: Vec::new(),
            active: None,
        }
    }

    pub fn push(&mut self, samples: &[f32]) -> Result<Vec<Utterance>, String> {
        self.pending.extend_from_slice(samples);
        let pending = mem::take(&mut self.pending);
        let (windows, rest) = pending.as_chunks::<WINDOW>();
        self.pending = rest.to_vec();
        let mut utterances = Vec::new();
        for window in windows {
            utterances.extend(self.accept(window)?);
        }
        Ok(utterances)
    }

    pub fn flush(&mut self) -> Option<Utterance> {
        let rest = mem::take(&mut self.pending);
        self.position += rest.len() as u64;
        if let Some(active) = &mut self.active {
            active.audio.extend_from_slice(&rest);
            active.silence += if active.silence > 0 { rest.len() } else { 0 };
        }
        let utterance = self.finish();
        self.pre_roll.clear();
        utterance
    }

    pub fn seek(&mut self, position: u64) {
        self.pending.clear();
        self.pre_roll.clear();
        self.active = None;
        self.detector.reset();
        self.position = position;
    }

    fn accept(&mut self, window: &[f32]) -> Result<Option<Utterance>, String> {
        let energy: f32 = window.iter().map(|s| s * s).sum();
        let probability = if energy > 0.0 {
            self.detector.probability(window)?
        } else {
            0.0
        };
        let speaking = self.active.as_ref().is_some_and(|a| a.silence == 0);
        let speech = probability >= if speaking { SPEECH_OFF } else { SPEECH_ON };
        let window_start = self.position;
        self.position += WINDOW as u64;

        if self.active.is_none() && speech {
            let audio = mem::take(&mut self.pre_roll);
            self.active = Some(Active {
                start: window_start - audio.len() as u64,
                lead: audio.len(),
                audio,
                frames: Vec::new(),
                silence: 0,
                continued: false,
            });
        }

        let Some(active) = &mut self.active else {
            self.pre_roll.extend_from_slice(window);
            let excess = self.pre_roll.len().saturating_sub(PRE_ROLL);
            self.pre_roll.drain(..excess);
            return Ok(None);
        };

        active.audio.extend_from_slice(window);
        active.frames.push(Frame { energy, speech });
        active.silence = if speech { 0 } else { active.silence + WINDOW };

        if active.silence >= END_SILENCE {
            return Ok(self.finish());
        }
        if active.audio.len() + WINDOW > MAX_UTTERANCE {
            return Ok(Some(active.split()));
        }
        Ok(None)
    }

    fn finish(&mut self) -> Option<Utterance> {
        let mut active = self.active.take()?;
        self.detector.reset();
        let speech_end = active.audio.len() - active.silence;
        let kept = (speech_end + TAIL).min(active.audio.len());
        let unused = active.audio.split_off(kept);
        self.pre_roll = unused[unused.len().saturating_sub(PRE_ROLL)..].to_vec();
        active.is_relevant().then_some(Utterance {
            start: active.start,
            end: active.start + speech_end as u64,
            audio: active.audio,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Loudness {
        calls: usize,
        resets: usize,
    }

    impl SpeechDetector for Loudness {
        fn probability(&mut self, window: &[f32]) -> Result<f32, String> {
            self.calls += 1;
            Ok(window.iter().fold(0.0, |peak, s| s.abs().max(peak)))
        }

        fn reset(&mut self) {
            self.resets += 1;
        }
    }

    struct Failing;

    impl SpeechDetector for Failing {
        fn probability(&mut self, _: &[f32]) -> Result<f32, String> {
            Err("boom".into())
        }

        fn reset(&mut self) {}
    }

    fn segmenter() -> Segmenter<Loudness> {
        Segmenter::new(Loudness::default())
    }

    fn windows(level: f32, count: usize) -> Vec<f32> {
        vec![level; count * WINDOW]
    }

    #[test]
    fn closes_an_utterance_after_600_ms_of_silence() {
        let mut segmenter = segmenter();
        assert!(segmenter.push(&windows(0.1, 20)).unwrap().is_empty());
        assert!(segmenter.push(&windows(0.9, 30)).unwrap().is_empty());
        assert!(segmenter.push(&windows(0.1, 18)).unwrap().is_empty());
        let utterances = segmenter.push(&windows(0.1, 1)).unwrap();

        assert_eq!(utterances.len(), 1);
        assert_eq!(utterances[0].start, (20 * WINDOW - PRE_ROLL) as u64);
        assert_eq!(utterances[0].end, (50 * WINDOW) as u64);
        assert_eq!(utterances[0].audio.len(), PRE_ROLL + 30 * WINDOW + TAIL);
        assert_eq!(utterances[0].audio[0], 0.1);
        assert_eq!(utterances[0].audio[PRE_ROLL], 0.9);
        assert_eq!(segmenter.detector.resets, 1);
    }

    #[test]
    fn a_short_pause_stays_inside_the_utterance() {
        let mut segmenter = segmenter();
        let audio = [windows(0.9, 10), windows(0.1, 15), windows(0.9, 10)].concat();
        assert!(segmenter.push(&audio).unwrap().is_empty());
        let utterance = segmenter.push(&windows(0.0, 19)).unwrap().remove(0);
        assert_eq!((utterance.start, utterance.end), (0, 35 * WINDOW as u64));
    }

    #[test]
    fn hysteresis_keeps_weak_speech_but_does_not_start_on_it() {
        let mut segmenter = segmenter();
        segmenter.push(&windows(0.4, 30)).unwrap();
        assert!(segmenter.active.is_none());
        segmenter.push(&windows(0.6, 1)).unwrap();
        segmenter.push(&windows(0.4, 30)).unwrap();
        assert_eq!(segmenter.active.as_ref().unwrap().silence, 0);
    }

    #[test]
    fn ignores_noises_shorter_than_250_ms() {
        let mut segmenter = segmenter();
        let click = [windows(0.9, 7), windows(0.1, 30)].concat();
        assert!(segmenter.push(&click).unwrap().is_empty());
        let word = [windows(0.9, 8), windows(0.1, 30)].concat();
        assert_eq!(segmenter.push(&word).unwrap().len(), 1);
    }

    #[test]
    fn consecutive_utterances_never_share_audio() {
        let mut segmenter = segmenter();
        let turn = [windows(0.9, 20), windows(0.1, 19)].concat();
        let first = segmenter.push(&turn).unwrap().remove(0);
        let second = segmenter.push(&turn).unwrap().remove(0);
        assert!(first.start + first.audio.len() as u64 <= second.start);
        assert_eq!(second.start, (39 * WINDOW - PRE_ROLL) as u64);
    }

    #[test]
    fn long_speech_is_split_at_the_quietest_moment_without_losing_audio() {
        let mut segmenter = segmenter();
        let mut audio = windows(0.9, 800);
        let breath = 350 * WINDOW;
        audio[breath..breath + WINDOW].fill(0.6);
        let mut utterances = segmenter.push(&audio).unwrap();
        utterances.extend(segmenter.flush());

        assert_eq!(utterances[0].end, (breath + WINDOW) as u64);
        assert!(utterances.len() >= 3);
        assert!(utterances.iter().all(|u| u.audio.len() <= MAX_UTTERANCE));
        let mut expected = 0;
        for utterance in &utterances {
            assert_eq!(utterance.start, expected);
            expected += utterance.audio.len() as u64;
        }
        assert_eq!(expected, audio.len() as u64);
    }

    #[test]
    fn a_short_ending_after_a_split_is_kept() {
        let mut segmenter = segmenter();
        let mut audio = windows(0.9, 376);
        audio[372 * WINDOW..373 * WINDOW].fill(0.6);
        let split = segmenter.push(&audio).unwrap();
        assert_eq!(split.len(), 1);
        let ending = segmenter.push(&windows(0.0, 19)).unwrap();
        assert_eq!(ending.len(), 1);
        assert_eq!(ending[0].start, split[0].end);
        assert_eq!(ending[0].end, 376 * WINDOW as u64);
    }

    #[test]
    fn a_split_during_a_pause_leaves_no_empty_utterance() {
        let mut segmenter = segmenter();
        let audio = [windows(0.9, 365), windows(0.1, 40)].concat();
        let utterances = segmenter.push(&audio).unwrap();
        assert_eq!(utterances.len(), 1);
        assert_eq!(utterances[0].end, 365 * WINDOW as u64);
        assert!(segmenter.active.is_none());
    }

    #[test]
    fn flush_returns_the_open_utterance_with_the_partial_window() {
        let mut segmenter = segmenter();
        segmenter.push(&vec![0.9; 10 * WINDOW + 100]).unwrap();
        let utterance = segmenter.flush().unwrap();
        assert_eq!(utterance.audio.len(), 10 * WINDOW + 100);
        assert_eq!(utterance.end, (10 * WINDOW + 100) as u64);
        assert_eq!(segmenter.flush(), None);
    }

    #[test]
    fn seek_moves_the_clock_and_forgets_old_audio() {
        let mut segmenter = segmenter();
        segmenter.push(&windows(0.9, 10)).unwrap();
        segmenter.seek(160_000);
        let turn = [windows(0.9, 10), windows(0.0, 19)].concat();
        let utterance = segmenter.push(&turn).unwrap().remove(0);
        assert_eq!(utterance.start, 160_000);
        assert_eq!(utterance.end, 160_000 + 10 * WINDOW as u64);
    }

    #[test]
    fn digital_silence_never_reaches_the_detector() {
        let mut segmenter = segmenter();
        segmenter.push(&windows(0.0, 50)).unwrap();
        assert_eq!(segmenter.detector.calls, 0);
        assert_eq!(segmenter.position, 50 * WINDOW as u64);
    }

    #[test]
    fn detector_failures_are_reported() {
        let mut segmenter = Segmenter::new(Failing);
        segmenter.seek(0);
        assert_eq!(segmenter.push(&windows(0.5, 1)), Err("boom".into()));
    }
}
