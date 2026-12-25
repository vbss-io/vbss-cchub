use super::*;
use crate::protocol::VoiceCommand;

// Splitting errs towards moving too little: a line left behind is one click to correct.
const SPLIT_MARGIN: f32 = 0.05;
const SPLIT_ROUNDS: usize = 10;

impl Tracker {
    /// The answer to a split always names that line, changed or not.
    pub fn apply(&mut self, command: VoiceCommand) -> Vec<Change> {
        let before = self.voices();
        let asked = match command {
            VoiceCommand::Keep { voice } => {
                self.keep(voice);
                None
            }
            VoiceCommand::Join { from, into } => {
                self.join(from, into);
                None
            }
            VoiceCommand::Line { segment, voice } => {
                self.correct(segment, voice);
                None
            }
            VoiceCommand::Split { segment } => self.split(segment).then_some(segment),
        };
        let mut changes = self.changes_since(&before);
        if let Some(segment) = asked {
            if changes.iter().all(|(changed, _)| *changed != segment) {
                let voice = self.position(segment).and_then(|i| self.lines[i].voice);
                changes.push((segment, voice));
            }
        }
        changes
    }

    fn position(&self, segment: u64) -> Option<usize> {
        self.lines.iter().position(|line| line.segment == segment)
    }

    // A joined number stands for the voice it went into.
    fn resolve(&self, voice: u32) -> Option<u32> {
        let mut voice = voice;
        while let Some(&into) = self.joined.get(&voice) {
            voice = into;
        }
        (1..=self.issued).contains(&voice).then_some(voice)
    }

    // The user may name a voice just as it was folded away, so its lines come back.
    fn revive(&mut self, voice: u32) {
        if self.lines.iter().any(|line| line.voice == Some(voice)) {
            return;
        }
        let gone =
            |line: &Line| line.left == Some(voice) && !line.pinned && line.voice != Some(voice);
        // A voice the user vouched for keeps its lines if these are all it has.
        let stays: BTreeSet<u32> = self
            .kept
            .iter()
            .copied()
            .filter(|&kept| {
                let mut lines = self.lines.iter().filter(|line| line.voice == Some(kept));
                lines.clone().next().is_some() && lines.all(gone)
            })
            .collect();
        let mut left = BTreeSet::new();
        for line in &mut self.lines {
            if gone(line) && !line.voice.is_some_and(|v| stays.contains(&v)) {
                left.extend(line.voice);
                line.voice = Some(voice);
                line.left = None;
            }
        }
        self.rebuild(voice);
        left.into_iter().for_each(|other| self.rebuild(other));
    }

    fn rebuild(&mut self, voice: u32) {
        let lines = || {
            self.lines
                .iter()
                .filter(|line| line.voice == Some(voice) && line.usable())
        };
        let clear = lines().any(|line| line.seconds >= CLUSTER_LINE_SECONDS || line.pinned);
        let mut sum: Vec<f32> = Vec::new();
        for line in
            lines().filter(|line| !clear || line.seconds >= CLUSTER_LINE_SECONDS || line.pinned)
        {
            if sum.is_empty() {
                sum = vec![0.0; line.embedding.len()];
            }
            add(&mut sum, &line.embedding, line.weight().min(WEIGHT_SECONDS));
        }
        if sum.is_empty() {
            return;
        }
        match self
            .groups
            .binary_search_by_key(&voice, |group| group.voice)
        {
            Ok(found) => self.groups[found] = Group::new(voice, sum),
            Err(place) => self.groups.insert(place, Group::new(voice, sum)),
        }
    }

    fn keep(&mut self, voice: u32) {
        let Some(voice) = self.resolve(voice) else {
            return;
        };
        self.revive(voice);
        self.kept.insert(voice);
    }

    fn join(&mut self, from: u32, into: u32) {
        let (Some(from), Some(into)) = (self.resolve(from), self.resolve(into)) else {
            return;
        };
        if from == into {
            return;
        }
        self.revive(into);
        self.revive(from);
        for line in &mut self.lines {
            if line.voice == Some(from) {
                line.voice = Some(into);
            }
            if line.left == Some(from) {
                line.left = Some(into);
            }
        }
        self.groups.retain(|group| group.voice != from);
        self.joined.insert(from, into);
        self.kept.remove(&from);
        self.kept.insert(into);
        self.rebuild(into);
    }

    fn correct(&mut self, segment: u64, voice: u32) {
        let (Some(i), Some(voice)) = (self.position(segment), self.resolve(voice)) else {
            return;
        };
        self.revive(voice);
        let old = self.lines[i].voice;
        let line = &mut self.lines[i];
        line.voice = Some(voice);
        line.pinned = true;
        line.left = None;
        self.kept.insert(voice);
        self.rebuild(voice);
        if let Some(old) = old.filter(|old| *old != voice) {
            self.settle(old);
        }
    }

    // A voice left without lines must not keep a centre made of what went elsewhere.
    fn settle(&mut self, voice: u32) {
        if self.lines.iter().any(|line| line.voice == Some(voice)) {
            self.rebuild(voice);
        } else {
            self.groups.retain(|group| group.voice != voice);
        }
    }

    fn split(&mut self, segment: u64) -> bool {
        let Some(i) = self.position(segment) else {
            return false;
        };
        let line = &mut self.lines[i];
        line.pinned = true;
        line.left = None;
        if !line.usable() {
            line.voice = None;
            return true;
        }
        let old = line.voice;
        let new = self.issue();
        self.lines[i].voice = Some(new);
        self.kept.insert(new);
        self.split_off.insert(new);
        if let Some(old) = old {
            for other in self.alike(old, i) {
                self.lines[other].voice = Some(new);
                self.lines[other].left = None;
            }
            if self.lines.iter().any(|line| line.voice == Some(old)) {
                self.kept.insert(old);
            }
            self.settle(old);
        }
        self.rebuild(new);
        true
    }

    // Two-means over the voice being split, the line that is somebody else against all its
    // others; seeding the far side with one line instead took lines of the wrong person.
    fn alike(&self, old: u32, seed: usize) -> Vec<usize> {
        let candidates: Vec<usize> = (0..self.lines.len())
            .filter(|&i| {
                let line = &self.lines[i];
                line.voice == Some(old) && line.usable() && !line.pinned
            })
            .collect();
        let example = &self.lines[seed].embedding;
        let mut ours = example.clone();
        let mut theirs = vec![0.0; example.len()];
        for &i in &candidates {
            let line = &self.lines[i];
            add(
                &mut theirs,
                &line.embedding,
                line.weight().min(WEIGHT_SECONDS),
            );
        }
        let mut sides = Vec::new();
        for _ in 0..SPLIT_ROUNDS {
            let (near, far) = (unit(&ours), unit(&theirs));
            let next: Vec<bool> = candidates
                .iter()
                .map(|&i| {
                    let embedding = &self.lines[i].embedding;
                    dot(&near, embedding) > dot(&far, embedding)
                })
                .collect();
            if next == sides {
                break;
            }
            sides = next;
            ours = example
                .iter()
                .map(|v| v * self.lines[seed].weight().min(WEIGHT_SECONDS))
                .collect();
            theirs = vec![0.0; example.len()];
            for (&i, &near) in candidates.iter().zip(&sides) {
                let line = &self.lines[i];
                if line.seconds >= CLUSTER_LINE_SECONDS {
                    let side = if near { &mut ours } else { &mut theirs };
                    add(side, &line.embedding, line.weight().min(WEIGHT_SECONDS));
                }
            }
        }
        let (near, far) = (unit(&ours), unit(&theirs));
        candidates
            .into_iter()
            .filter(|&i| {
                let embedding = &self.lines[i].embedding;
                dot(&near, embedding) - dot(&far, embedding) >= SPLIT_MARGIN
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn voice(person: usize) -> Vec<f32> {
        let mut vector = vec![0.0; 16];
        vector[person] = 1.0;
        vector
    }

    fn between(a: usize, b: usize, share: f32) -> Vec<f32> {
        let mut vector = voice(a);
        vector[a] = share;
        vector[b] = (1.0 - share * share).sqrt();
        vector
    }

    // Two people alike enough to be heard as one.
    fn twin(line: u64) -> Vec<f32> {
        let mut vector = voice(0);
        vector[0] = 0.8;
        vector[1 + usize::from(line % 2 == 1)] = 0.6;
        vector
    }

    fn voices(tracker: &Tracker) -> Vec<Option<u32>> {
        tracker.voices()
    }

    // Lines 1 and 3 are voice 1, lines 2 and 4 voice 2, all long.
    fn two() -> Tracker {
        let mut tracker = Tracker::default();
        for segment in 1..=4 {
            tracker.add(segment, 4.0, voice(usize::from(segment % 2 == 0)));
        }
        tracker
    }

    fn keep(tracker: &mut Tracker, voice: u32) -> Vec<Change> {
        tracker.apply(VoiceCommand::Keep { voice })
    }

    fn join(tracker: &mut Tracker, from: u32, into: u32) -> Vec<Change> {
        tracker.apply(VoiceCommand::Join { from, into })
    }

    fn line(tracker: &mut Tracker, segment: u64, voice: u32) -> Vec<Change> {
        tracker.apply(VoiceCommand::Line { segment, voice })
    }

    fn split(tracker: &mut Tracker, segment: u64) -> Vec<Change> {
        tracker.apply(VoiceCommand::Split { segment })
    }

    #[test]
    fn unknown_ids_change_nothing() {
        let mut tracker = two();
        let before = voices(&tracker);
        assert_eq!(keep(&mut tracker, 9), []);
        assert_eq!(join(&mut tracker, 9, 1), []);
        assert_eq!(join(&mut tracker, 1, 9), []);
        assert_eq!(join(&mut tracker, 1, 1), []);
        assert_eq!(line(&mut tracker, 99, 1), []);
        assert_eq!(line(&mut tracker, 1, 9), []);
        assert_eq!(split(&mut tracker, 99), []);
        assert_eq!(voices(&tracker), before);
        assert!(tracker.kept.is_empty());
        let mut empty = Tracker::default();
        assert_eq!(keep(&mut empty, 1), []);
        assert_eq!(split(&mut empty, 1), []);
    }

    #[test]
    fn a_line_stays_where_the_user_put_it() {
        let mut tracker = two();
        assert_eq!(line(&mut tracker, 1, 2), [(1, Some(2))]);
        assert_eq!(line(&mut tracker, 1, 2), []);
        for segment in 5..=30 {
            tracker.add(segment, 4.0, voice(usize::from(segment % 2 == 0)));
        }
        tracker.finish();
        assert_eq!(voices(&tracker)[0], Some(2));
        assert_eq!(line(&mut tracker, 1, 1), [(1, Some(1))]);
    }

    #[test]
    fn a_line_without_a_usable_voice_can_still_be_placed_or_split() {
        let mut tracker = two();
        tracker.add(5, 0.2, Vec::new());
        assert_eq!(voices(&tracker)[4], None);
        assert_eq!(line(&mut tracker, 5, 2), [(5, Some(2))]);
        assert_eq!(split(&mut tracker, 5), [(5, None)]);
        assert_eq!(split(&mut tracker, 5), [(5, None)]);
        assert_eq!(tracker.issued, 2);
        tracker.finish();
        assert_eq!(voices(&tracker)[4], None);
    }

    #[test]
    fn keeping_a_voice_just_folded_brings_it_back() {
        let mut tracker = Tracker::default();
        tracker.add(1, 4.0, voice(0));
        tracker.add(2, 4.0, between(0, 1, 0.39));
        let merged = tracker.add(3, 6.0, between(0, 1, 0.89));
        assert_eq!(merged.changes, [(2, Some(1))]);
        assert_eq!(keep(&mut tracker, 2), [(2, Some(2))]);
        assert_eq!(keep(&mut tracker, 2), []);
        keep(&mut tracker, 1);
        tracker.add(4, 6.0, between(0, 1, 0.89));
        tracker.finish();
        assert_eq!(voices(&tracker)[..2], [Some(1), Some(2)]);
    }

    #[test]
    fn kept_voices_are_never_folded_into_each_other() {
        let mut tracker = Tracker::default();
        tracker.add(1, 4.0, voice(0));
        tracker.add(2, 4.0, between(0, 1, 0.39));
        keep(&mut tracker, 1);
        keep(&mut tracker, 2);
        for segment in 3..=12 {
            tracker.add(segment, 6.0, between(0, 1, 0.89));
        }
        tracker.finish();
        assert_eq!(voices(&tracker)[..2], [Some(1), Some(2)]);
    }

    #[test]
    fn an_unnamed_voice_folds_into_a_kept_newer_one_under_its_number() {
        let mut tracker = Tracker::default();
        tracker.add(1, 4.0, voice(0));
        tracker.add(2, 4.0, between(0, 1, 0.39));
        keep(&mut tracker, 2);
        let merged = tracker.add(3, 6.0, between(0, 1, 0.89));
        assert_eq!(
            (merged.voice, merged.changes),
            (Some(2), vec![(1, Some(2))])
        );
    }

    #[test]
    fn joins_chain_and_a_joined_number_never_comes_back() {
        let mut tracker = two();
        tracker.add(5, 4.0, voice(2));
        assert_eq!(join(&mut tracker, 2, 1), [(2, Some(1)), (4, Some(1))]);
        assert_eq!(join(&mut tracker, 1, 2), []);
        assert_eq!(join(&mut tracker, 1, 3).len(), 4);
        assert_eq!(join(&mut tracker, 2, 3), []);
        assert_eq!(keep(&mut tracker, 2), []);
        assert_eq!(line(&mut tracker, 5, 1), []);
        for segment in 6..=25 {
            tracker.add(segment, 4.0, voice((segment % 3) as usize));
        }
        tracker.finish();
        assert_eq!(voices(&tracker)[..5], [Some(3); 5]);
        assert!(voices(&tracker).iter().all(|v| !matches!(v, Some(1 | 2))));
    }

    #[test]
    fn a_split_takes_the_lines_like_it_and_answers_with_the_line() {
        let mut tracker = Tracker::default();
        for segment in 0..12 {
            tracker.add(segment, 4.0, twin(segment));
        }
        assert!(voices(&tracker).iter().all(|v| *v == Some(1)));
        let changes = split(&mut tracker, 5);
        assert!(changes.contains(&(5, Some(2))));
        for segment in 12..24 {
            tracker.add(segment, 4.0, twin(segment));
        }
        tracker.finish();
        let expected: Vec<_> = (0..24).map(|i| Some(1 + (i % 2))).collect();
        assert_eq!(voices(&tracker), expected);
    }

    #[test]
    fn bringing_a_voice_back_never_empties_one_the_user_vouched_for() {
        let mut tracker = two();
        keep(&mut tracker, 1);
        tracker.issued = 3;
        tracker.lines[0].left = Some(3);
        tracker.lines[2].left = Some(3);
        keep(&mut tracker, 3);
        assert_eq!(voices(&tracker), [1, 2, 1, 2].map(Some));
    }

    #[test]
    fn two_splits_close_together_give_two_voices() {
        let mut tracker = Tracker::default();
        for segment in 0..12 {
            tracker.add(segment, 4.0, twin(segment));
        }
        split(&mut tracker, 5);
        let again = split(&mut tracker, 7);
        assert!(again.contains(&(7, Some(3))));
        assert_eq!(voices(&tracker)[5], Some(2));
        assert_eq!(split(&mut tracker, 7).last(), Some(&(7, Some(4))));
        tracker.finish();
        assert_eq!(voices(&tracker)[0], Some(1));
        assert_eq!(voices(&tracker)[5], Some(2));
        assert_eq!(voices(&tracker)[7], Some(4));
    }

    fn draw(seed: &mut u64, below: u64) -> u64 {
        *seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        (*seed >> 33) % below
    }

    // Six people, two of them pairs alike enough to be confused.
    fn someone(seed: &mut u64) -> Vec<f32> {
        let person = draw(seed, 6) as usize;
        let mut vector = match person {
            4 => between(0, 1, 0.75),
            5 => between(2, 3, 0.75),
            _ => voice(person),
        };
        for value in &mut vector {
            *value += (draw(seed, 1_000) as f32 / 1_000.0 - 0.5) * 0.45;
        }
        unit(&vector)
    }

    // What the Hub would show, built only from what the engine sends.
    struct Meeting {
        tracker: Tracker,
        shown: BTreeMap<u64, Option<u32>>,
        placed: BTreeMap<u64, Option<u32>>,
    }

    impl Meeting {
        fn show(&mut self, changes: &[Change]) {
            self.shown.extend(changes.iter().copied());
        }

        fn check(&self, kept: &BTreeMap<u32, usize>, command: Option<VoiceCommand>, step: &str) {
            let tracker = &self.tracker;
            for line in &tracker.lines {
                assert_eq!(self.shown[&line.segment], line.voice, "shown {step}");
                if let Some(voice) = line.voice {
                    assert!((1..=tracker.issued).contains(&voice), "number {step}");
                    assert!(!tracker.joined.contains_key(&voice), "joined {step}");
                }
            }
            for (segment, voice) in &self.placed {
                assert_eq!(self.shown[segment], *voice, "placed line {segment} {step}");
            }
            let numbers: Vec<u32> = tracker.groups.iter().map(|g| g.voice).collect();
            assert!(numbers.windows(2).all(|w| w[0] < w[1]), "order {step}");
            assert!(numbers.iter().all(|v| !tracker.joined.contains_key(v)));
            let counts = tracker.line_counts();
            for (voice, had) in kept {
                if let Some(VoiceCommand::Join { .. }) = command {
                    if tracker.joined.contains_key(voice) {
                        continue;
                    }
                }
                assert!(tracker.kept.contains(voice), "kept {voice} {step}");
                let moved_by_the_user = matches!(
                    command,
                    Some(VoiceCommand::Line { .. } | VoiceCommand::Split { .. })
                );
                assert!(
                    *had == 0 || moved_by_the_user || counts.contains_key(voice),
                    "kept voice {voice} lost its lines {step}"
                );
            }
        }

        fn kept(&self) -> BTreeMap<u32, usize> {
            let counts = self.tracker.line_counts();
            self.tracker
                .kept
                .iter()
                .map(|voice| (*voice, counts.get(voice).copied().unwrap_or(0)))
                .collect()
        }

        fn command(&mut self, command: VoiceCommand, step: &str) {
            let kept = self.kept();
            let changes = self.tracker.apply(command);
            self.show(&changes);
            match command {
                VoiceCommand::Line { segment, voice } => {
                    if let (Some(i), Some(voice)) =
                        (self.tracker.position(segment), self.tracker.resolve(voice))
                    {
                        assert_eq!(self.tracker.lines[i].voice, Some(voice), "line {step}");
                        self.placed.insert(segment, Some(voice));
                    }
                }
                VoiceCommand::Split { segment } => {
                    if let Some(i) = self.tracker.position(segment) {
                        assert!(changes.iter().any(|c| c.0 == segment), "answer {step}");
                        self.placed.insert(segment, self.tracker.lines[i].voice);
                    }
                }
                VoiceCommand::Join { .. } => {
                    for voice in self.placed.values_mut() {
                        while let Some(into) = voice.and_then(|v| self.tracker.joined.get(&v)) {
                            *voice = Some(*into);
                        }
                    }
                }
                VoiceCommand::Keep { .. } => {}
            }
            self.check(&kept, Some(command), step);
        }
    }

    #[test]
    fn random_meetings_respect_every_choice() {
        let mut commands = 0;
        for round in 0..300u64 {
            let mut seed = round * 977 + 1;
            let mut meeting = Meeting {
                tracker: Tracker::default(),
                shown: BTreeMap::new(),
                placed: BTreeMap::new(),
            };
            let mut lines = 0;
            for turn in 0..160 {
                let step = format!("round {round} turn {turn}");
                let voice = 1 + draw(&mut seed, u64::from(meeting.tracker.issued) + 2) as u32;
                let other = 1 + draw(&mut seed, u64::from(meeting.tracker.issued) + 2) as u32;
                let segment = draw(&mut seed, lines + 2);
                let command = match draw(&mut seed, 100) {
                    0..=6 => Some(VoiceCommand::Keep { voice }),
                    7..=9 => Some(VoiceCommand::Join {
                        from: voice,
                        into: other,
                    }),
                    10..=15 => Some(VoiceCommand::Line { segment, voice }),
                    16..=20 => Some(VoiceCommand::Split { segment }),
                    _ => None,
                };
                if let Some(command) = command {
                    commands += 1;
                    meeting.command(command, &step);
                    continue;
                }
                let kept = meeting.kept();
                let seconds = 0.3 + draw(&mut seed, 80) as f32 / 10.0;
                let embedding = if draw(&mut seed, 10) == 0 {
                    Vec::new()
                } else {
                    someone(&mut seed)
                };
                let added = meeting.tracker.add(lines, seconds, embedding);
                meeting.shown.insert(lines, added.voice);
                meeting.show(&added.changes);
                lines += 1;
                meeting.check(&kept, None, &step);
            }
            let kept = meeting.kept();
            let changes = meeting.tracker.finish();
            meeting.show(&changes);
            meeting.check(&kept, None, &format!("round {round} end"));
        }
        assert!(commands > 5_000);
    }

    #[test]
    fn moving_the_only_line_of_a_voice_takes_its_example_along() {
        let mut tracker = Tracker::default();
        tracker.add(1, 4.0, voice(0));
        tracker.add(2, 4.0, voice(1));
        tracker.apply(VoiceCommand::Line {
            segment: 2,
            voice: 1,
        });
        assert_eq!(tracker.add(3, 4.0, voice(1)).voice, Some(1));
    }

    #[test]
    fn splitting_the_only_line_of_a_voice_moves_it_alone() {
        let mut tracker = two();
        tracker.add(5, 4.0, voice(2));
        assert_eq!(split(&mut tracker, 5), [(5, Some(4))]);
        assert!(!tracker.kept.contains(&3));
    }
}
