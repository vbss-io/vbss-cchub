use std::collections::{BTreeMap, BTreeSet};
use std::mem;

mod choices;

// Thresholds tuned on the simulated calls of the voice feasibility study.
const ASSIGN: f32 = 0.407;
const OPEN_BELOW: f32 = 0.418;
const ASSIGN_SHORT: f32 = 0.404;
const MARGIN: f32 = 0.1;
const MERGE: f32 = 0.487;
const CLUSTER: f32 = 0.35;
const OPEN_SECONDS: f32 = 2.0;
const LEARN_SECONDS: f32 = 3.0;
const CLUSTER_LINE_SECONDS: f32 = 1.5;
const CLUSTER_VOICE_SECONDS: f32 = 6.0;
const WEIGHT_SECONDS: f32 = 6.0;
const MAX_OPEN_VOICES: usize = 63;

// Clustering is quadratic: longer meetings are sampled evenly to keep its cost flat.
const MAX_CLUSTERED: usize = 2_000;
const REASSIGN_EVERY: usize = 10;

pub type Change = (u64, Option<u32>);

struct Line {
    segment: u64,
    seconds: f32,
    // Empty when the line has no usable voice.
    embedding: Vec<f32>,
    voice: Option<u32>,
    // The user said whose it is, so nothing but the user moves it.
    pinned: bool,
    left: Option<u32>,
}

impl Line {
    fn weight(&self) -> f32 {
        self.seconds.max(0.1)
    }

    fn usable(&self) -> bool {
        !self.embedding.is_empty()
    }

    fn move_to(&mut self, voice: Option<u32>) {
        if self.voice != voice {
            self.left = self.voice;
            self.voice = voice;
        }
    }
}

struct Group {
    voice: u32,
    sum: Vec<f32>,
    unit: Vec<f32>,
}

impl Group {
    fn new(voice: u32, sum: Vec<f32>) -> Self {
        let unit = unit(&sum);
        Group { voice, sum, unit }
    }

    fn add(&mut self, vector: &[f32], weight: f32) {
        add(&mut self.sum, vector, weight);
        self.unit = unit(&self.sum);
    }
}

struct Cluster {
    number: Option<u32>,
    centre: Vec<f32>,
}

#[derive(Debug, PartialEq)]
pub struct Added {
    pub voice: Option<u32>,
    pub changes: Vec<Change>,
}

#[derive(Default)]
pub struct Tracker {
    lines: Vec<Line>,
    groups: Vec<Group>,
    issued: u32,
    heard: usize,
    // Voices the user vouched for: never folded into each other, never renumbered.
    kept: BTreeSet<u32>,
    joined: BTreeMap<u32, u32>,
    // Born from a split on little evidence, these swallow no other voice during the meeting.
    split_off: BTreeSet<u32>,
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    let (a, a_rest) = a.as_chunks::<8>();
    let (b, b_rest) = b.as_chunks::<8>();
    let mut lanes = [0.0f32; 8];
    for (x, y) in a.iter().zip(b) {
        for i in 0..8 {
            lanes[i] += x[i] * y[i];
        }
    }
    let rest: f32 = a_rest.iter().zip(b_rest).map(|(x, y)| x * y).sum();
    lanes.iter().sum::<f32>() + rest
}

fn add(sum: &mut [f32], vector: &[f32], weight: f32) {
    sum.iter_mut()
        .zip(vector)
        .for_each(|(s, v)| *s += v * weight);
}

fn unit(vector: &[f32]) -> Vec<f32> {
    let norm = dot(vector, vector).sqrt().max(f32::MIN_POSITIVE);
    vector.iter().map(|v| v / norm).collect()
}

fn best(scores: impl Iterator<Item = (usize, f32)>) -> Option<(usize, f32)> {
    scores.fold(None, |best, (index, score)| match best {
        Some((_, top)) if top >= score => best,
        _ => Some((index, score)),
    })
}

fn agglomerate(sums: &[Vec<f32>], sizes: &[usize], apart: usize, stop: f32) -> Vec<Vec<usize>> {
    let count = sums.len();
    let mut similarity = vec![0.0f32; count * count];
    for a in 0..count {
        for b in a + 1..count {
            let score = dot(&sums[a], &sums[b]) / (sizes[a] * sizes[b]) as f32;
            similarity[a * count + b] = score;
            similarity[b * count + a] = score;
        }
    }
    let mut members: Vec<Vec<usize>> = (0..count).map(|i| vec![i]).collect();
    let mut open = vec![true; count];
    let mut size: Vec<f32> = sizes.iter().map(|&size| size as f32).collect();
    let mut chain: Vec<usize> = Vec::new();
    let mut unstarted = 0;
    loop {
        let Some(&top) = chain.last() else {
            while unstarted < count && !open[unstarted] {
                unstarted += 1;
            }
            if unstarted == count {
                break;
            }
            chain.push(unstarted);
            continue;
        };
        let previous = chain.len().checked_sub(2).map(|i| chain[i]);
        let row = &similarity[top * count..][..count];
        let others = (0..count).filter(|&j| open[j] && j != top && (top >= apart || j >= apart));
        let nearest = best(previous.into_iter().chain(others).map(|j| (j, row[j])));
        match nearest {
            Some((next, score)) if score >= stop && Some(next) != previous => chain.push(next),
            Some((other, score)) if score >= stop => {
                let (keep, gone) = (top.min(other), top.max(other));
                let (kept, taken) = (size[keep], size[gone]);
                size[keep] += taken;
                for j in 0..count {
                    let merged = (similarity[keep * count + j] * kept
                        + similarity[gone * count + j] * taken)
                        / (kept + taken);
                    similarity[keep * count + j] = merged;
                    similarity[j * count + keep] = merged;
                }
                let moved = mem::take(&mut members[gone]);
                members[keep].extend(moved);
                open[gone] = false;
                chain.truncate(chain.len() - 2);
            }
            _ => {
                open[top] = false;
                chain.pop();
            }
        }
    }
    members.retain(|cluster| !cluster.is_empty());
    members
}

impl Tracker {
    /// An empty embedding is a line with no usable voice: the user can still say whose it is.
    pub fn add(&mut self, segment: u64, seconds: f32, embedding: Vec<f32>) -> Added {
        let before = self.voices();
        let usable = !embedding.is_empty();
        let voice = usable.then(|| self.assign(seconds, &embedding)).flatten();
        self.lines.push(Line {
            segment,
            seconds,
            embedding,
            voice,
            pinned: false,
            left: None,
        });
        if usable {
            self.heard += 1;
            if self.heard.is_multiple_of(REASSIGN_EVERY) {
                self.reassign();
            }
        }
        Added {
            voice: self.lines.last().and_then(|line| line.voice),
            changes: self.changes_since(&before),
        }
    }

    pub fn finish(&mut self) -> Vec<Change> {
        let before = self.voices();
        self.regroup();
        self.changes_since(&before)
    }

    fn voices(&self) -> Vec<Option<u32>> {
        self.lines.iter().map(|line| line.voice).collect()
    }

    fn changes_since(&self, before: &[Option<u32>]) -> Vec<Change> {
        self.lines
            .iter()
            .zip(before)
            .filter(|(line, old)| line.voice != **old)
            .map(|(line, _)| (line.segment, line.voice))
            .collect()
    }

    fn line_counts(&self) -> BTreeMap<u32, usize> {
        let mut counts = BTreeMap::new();
        for voice in self.lines.iter().filter_map(|line| line.voice) {
            *counts.entry(voice).or_default() += 1;
        }
        counts
    }

    fn score(&self, voice: u32, embedding: &[f32]) -> f32 {
        self.groups
            .iter()
            .find(|group| group.voice == voice)
            .map_or(-1.0, |group| dot(&group.unit, embedding))
    }

    // Clustering again during the meeting spent a new number each time two alike voices
    // came apart, so meanwhile lines only move between the voices already there.
    fn reassign(&mut self) {
        let mut counts = self.line_counts();
        for i in 0..self.lines.len() {
            let line = &self.lines[i];
            if line.pinned || !line.usable() {
                continue;
            }
            let scores = self
                .groups
                .iter()
                .map(|group| dot(&group.unit, &line.embedding));
            let Some((k, score)) = best(scores.enumerate()).filter(|(_, s)| *s >= ASSIGN_SHORT)
            else {
                continue;
            };
            let target = self.groups[k].voice;
            if let Some(current) = line.voice.filter(|v| *v != target) {
                if self.kept.contains(&current)
                    && (counts[&current] == 1
                        || score - self.score(current, &line.embedding) < MARGIN)
                {
                    continue;
                }
                *counts.entry(current).or_default() -= 1;
            }
            if line.voice != Some(target) {
                *counts.entry(target).or_default() += 1;
            }
            self.lines[i].move_to(Some(target));
        }
    }

    fn issue(&mut self) -> u32 {
        self.issued += 1;
        self.issued
    }

    // Groups stay in the order their numbers were issued, so a merge keeps the older one.
    fn assign(&mut self, seconds: f32, embedding: &[f32]) -> Option<u32> {
        let scores: Vec<f32> = self
            .groups
            .iter()
            .map(|group| dot(&group.unit, embedding))
            .collect();
        let top = best(scores.iter().copied().enumerate());
        let score = top.map_or(-1.0, |(_, score)| score);
        let second = scores
            .iter()
            .enumerate()
            .filter(|(i, _)| top.is_some_and(|(k, _)| *i != k))
            .fold(-1.0f32, |second, (_, s)| second.max(*s));
        let long = seconds >= OPEN_SECONDS;
        let needed = if long { ASSIGN } else { ASSIGN_SHORT };
        let weight = seconds.min(WEIGHT_SECONDS);
        match top {
            Some((k, _)) if score >= needed && score - second >= MARGIN => {
                if seconds < LEARN_SECONDS {
                    return Some(self.groups[k].voice);
                }
                self.groups[k].add(embedding, weight);
                Some(self.merge(k))
            }
            _ if long && score < OPEN_BELOW && self.groups.len() < MAX_OPEN_VOICES => {
                let voice = self.issue();
                let sum = embedding.iter().map(|v| v * weight).collect();
                self.groups.push(Group::new(voice, sum));
                Some(voice)
            }
            _ => None,
        }
    }

    fn merge(&mut self, changed: usize) -> u32 {
        let voice = self.groups[changed].voice;
        let scores = self
            .groups
            .iter()
            .enumerate()
            .filter(|(i, group)| {
                *i != changed
                    && !(self.kept.contains(&group.voice) && self.kept.contains(&voice))
                    && !self.split_off.contains(&group.voice)
                    && !self.split_off.contains(&voice)
            })
            .map(|(i, group)| (i, dot(&group.unit, &self.groups[changed].unit)));
        let Some((other, _)) = best(scores).filter(|(_, score)| *score >= MERGE) else {
            return voice;
        };
        let (older, newer) = (changed.min(other), changed.max(other));
        let (keep, gone) = if self.kept.contains(&self.groups[newer].voice) {
            (newer, older)
        } else {
            (older, newer)
        };
        let gone_group = self.groups.remove(gone);
        let kept = &mut self.groups[if gone < keep { keep - 1 } else { keep }];
        kept.add(&gone_group.sum, 1.0);
        let survivor = kept.voice;
        for line in &mut self.lines {
            if line.voice == Some(gone_group.voice) {
                line.move_to(Some(survivor));
            }
        }
        survivor
    }

    // Kept voices enter as one cluster each, ahead of the single lines of everyone else.
    fn clusters(&self) -> (Vec<u32>, Vec<Cluster>) {
        let mut seeds: BTreeMap<u32, Vec<usize>> = BTreeMap::new();
        let mut rest = Vec::new();
        for (i, line) in self.lines.iter().enumerate().filter(|(_, l)| l.usable()) {
            match line.voice.filter(|voice| self.kept.contains(voice)) {
                Some(voice) => seeds.entry(voice).or_default().push(i),
                None if line.seconds >= CLUSTER_LINE_SECONDS => rest.push(i),
                None => {}
            }
        }
        if rest.len() > MAX_CLUSTERED {
            rest = (0..MAX_CLUSTERED)
                .map(|i| rest[i * rest.len() / MAX_CLUSTERED])
                .collect();
        }
        let numbers: Vec<u32> = seeds.keys().copied().collect();
        let items: Vec<Vec<usize>> = seeds
            .into_values()
            .chain(rest.into_iter().map(|i| vec![i]))
            .collect();
        let sums: Vec<Vec<f32>> = items
            .iter()
            .map(|item| {
                let mut sum = self.lines[item[0]].embedding.clone();
                for &i in &item[1..] {
                    add(&mut sum, &self.lines[i].embedding, 1.0);
                }
                sum
            })
            .collect();
        let sizes: Vec<usize> = items.iter().map(Vec::len).collect();
        let clusters = agglomerate(&sums, &sizes, numbers.len(), CLUSTER)
            .into_iter()
            .filter_map(|cluster| {
                let number = numbers.get(cluster[0]).copied();
                let lines = cluster
                    .iter()
                    .flat_map(|&i| &items[i])
                    .map(|&i| &self.lines[i]);
                let spoken: f32 = lines.clone().map(|line| line.seconds).sum();
                if number.is_none() && spoken < CLUSTER_VOICE_SECONDS {
                    return None;
                }
                let mut sum = vec![0.0; sums[0].len()];
                lines.for_each(|line| {
                    add(&mut sum, &line.embedding, line.weight().min(WEIGHT_SECONDS));
                });
                Some(Cluster {
                    number,
                    centre: unit(&sum),
                })
            })
            .collect();
        (numbers, clusters)
    }

    // A cluster takes over a number only when it holds most of the speech that number had,
    // so a number never moves to another person.
    fn inherit(&self, nearest: &[Option<usize>], clusters: &mut [Cluster]) {
        let mut total: BTreeMap<u32, f32> = BTreeMap::new();
        let mut shared: BTreeMap<(u32, usize), f32> = BTreeMap::new();
        for (line, cluster) in self.lines.iter().zip(nearest) {
            let Some(voice) = line.voice.filter(|voice| !self.kept.contains(voice)) else {
                continue;
            };
            *total.entry(voice).or_default() += line.weight();
            if let Some(cluster) = cluster {
                *shared.entry((voice, *cluster)).or_default() += line.weight();
            }
        }
        let mut shared: Vec<_> = shared.into_iter().collect();
        shared.sort_by(|a, b| b.1.total_cmp(&a.1));
        for ((voice, cluster), weight) in shared {
            if clusters[cluster].number.is_none() && 2.0 * weight > total[&voice] {
                clusters[cluster].number = Some(voice);
            }
        }
    }

    // A voice heard too little to form a cluster keeps its number and its lines.
    fn unclaimed(&self, nearest: &[Option<usize>], clusters: &[Cluster]) -> BTreeSet<u32> {
        self.groups
            .iter()
            .map(|group| group.voice)
            .filter(|voice| clusters.iter().all(|c| c.number != Some(*voice)))
            .filter(|voice| {
                let balance: f32 = self
                    .lines
                    .iter()
                    .zip(nearest)
                    .filter(|(line, _)| line.voice == Some(*voice))
                    .map(|(line, cluster)| match cluster {
                        None => line.weight(),
                        Some(_) => -line.weight(),
                    })
                    .sum();
                balance > 0.0
            })
            .collect()
    }

    fn regroup(&mut self) {
        let (kept_voices, mut clusters) = self.clusters();
        if clusters.is_empty() {
            return;
        }
        let nearest: Vec<Option<usize>> = self
            .lines
            .iter()
            .map(|line| {
                if line.pinned || !line.usable() {
                    return None;
                }
                let scores = clusters.iter().map(|c| dot(&c.centre, &line.embedding));
                let (found, score) =
                    best(scores.enumerate()).filter(|(_, s)| *s >= ASSIGN_SHORT)?;
                let own = clusters.iter().position(|c| {
                    c.number == line.voice && c.number.is_some_and(|v| self.kept.contains(&v))
                });
                match own {
                    Some(own) if score - dot(&clusters[own].centre, &line.embedding) < MARGIN => {
                        Some(own)
                    }
                    _ => Some(found),
                }
            })
            .collect();
        self.inherit(&nearest, &mut clusters);
        let unclaimed = self.unclaimed(&nearest, &clusters);
        let before = self.voices();
        for (i, cluster) in nearest.iter().enumerate() {
            if self.lines[i].pinned || !self.lines[i].usable() {
                continue;
            }
            let voice = match cluster {
                Some(cluster) => Some(match clusters[*cluster].number {
                    Some(voice) => voice,
                    None => *clusters[*cluster].number.insert(self.issue()),
                }),
                None => self.lines[i]
                    .voice
                    .filter(|voice| self.kept.contains(voice) || unclaimed.contains(voice)),
            };
            self.lines[i].move_to(voice);
        }
        self.restore_emptied(&kept_voices, &clusters, &before);
    }

    fn restore_emptied(&mut self, voices: &[u32], clusters: &[Cluster], before: &[Option<u32>]) {
        for &voice in voices {
            if self.lines.iter().any(|line| line.voice == Some(voice)) {
                continue;
            }
            let Some(cluster) = clusters.iter().find(|c| c.number == Some(voice)) else {
                continue;
            };
            let closest = best(
                (0..self.lines.len())
                    .filter(|&i| before[i] == Some(voice) && self.lines[i].usable())
                    .map(|i| (i, dot(&cluster.centre, &self.lines[i].embedding))),
            );
            if let Some((i, _)) = closest {
                self.lines[i].move_to(Some(voice));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn random(seed: &mut u64) -> f32 {
        *seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        (*seed >> 40) as f32 / (1u64 << 24) as f32 - 0.5
    }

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

    #[test]
    fn each_person_gets_the_next_number_and_doubt_stays_unknown() {
        let mut tracker = Tracker::default();
        assert_eq!(tracker.add(1, 1.0, voice(0)).voice, None);
        assert_eq!(tracker.add(2, 4.0, voice(0)).voice, Some(1));
        assert_eq!(tracker.add(3, 4.0, voice(1)).voice, Some(2));
        assert_eq!(tracker.add(4, 0.5, voice(1)).voice, Some(2));
        assert_eq!(tracker.add(5, 0.5, voice(2)).voice, None);
    }

    #[test]
    fn the_end_reports_only_the_lines_it_changes() {
        let mut tracker = Tracker::default();
        tracker.add(7, 1.8, voice(0));
        tracker.add(8, 4.0, voice(0));
        tracker.add(9, 4.0, voice(0));
        assert_eq!(tracker.finish(), [(7, Some(1))]);
        assert_eq!(Tracker::default().finish(), []);
    }

    #[test]
    fn merged_voices_keep_the_older_number_and_the_other_is_not_reused() {
        let mut tracker = Tracker::default();
        tracker.add(1, 4.0, voice(0));
        assert_eq!(tracker.add(2, 4.0, between(0, 1, 0.39)).voice, Some(2));
        let merged = tracker.add(3, 6.0, between(0, 1, 0.89));
        assert_eq!(merged.voice, Some(1));
        assert_eq!(merged.changes, [(2, Some(1))]);
        assert_eq!(tracker.add(4, 4.0, voice(3)).voice, Some(3));
    }

    #[test]
    fn the_end_joins_an_oversplit_voice_under_one_number() {
        let mut tracker = Tracker::default();
        tracker.add(1, 4.0, voice(0));
        tracker.add(2, 4.0, between(0, 1, 0.39));
        for segment in 3..9 {
            tracker.add(segment, 2.5, between(0, 1, 0.83));
        }
        assert_eq!(tracker.groups.len(), 2);
        let changes = tracker.finish();
        assert!(changes.contains(&(1, Some(2))) || changes.contains(&(2, Some(1))));
        assert!(changes
            .iter()
            .all(|(_, voice)| matches!(voice, Some(1 | 2))));
    }

    #[test]
    fn a_voice_heard_once_is_not_erased_at_the_end() {
        let mut tracker = Tracker::default();
        for segment in 0..5 {
            tracker.add(segment, 4.0, voice(0));
        }
        assert_eq!(tracker.add(5, 3.0, voice(1)).voice, Some(2));
        assert_eq!(tracker.add(6, 1.0, voice(1)).voice, Some(2));
        assert_eq!(tracker.finish(), []);
    }

    #[test]
    fn earlier_lines_are_reassigned_during_the_meeting_without_new_numbers() {
        let mut tracker = Tracker::default();
        tracker.add(0, 1.8, voice(0));
        let changes: Vec<_> = (1..REASSIGN_EVERY as u64)
            .flat_map(|segment| tracker.add(segment, 4.0, voice(0)).changes)
            .collect();
        assert_eq!(changes, [(0, Some(1))]);
        assert_eq!(tracker.issued, 1);
    }

    #[test]
    fn a_cluster_takes_a_number_only_with_most_of_its_speech() {
        let mut tracker = Tracker::default();
        for segment in 0..4 {
            tracker.add(segment, 4.0, voice(0));
        }
        let inherited = |nearest: [usize; 4]| {
            let mut clusters = [0, 1].map(|_| Cluster {
                number: None,
                centre: voice(0),
            });
            tracker.inherit(&nearest.map(Some), &mut clusters);
            clusters.map(|cluster| cluster.number)
        };
        assert_eq!(inherited([0, 0, 1, 1]), [None, None]);
        assert_eq!(inherited([1, 1, 1, 0]), [None, Some(1)]);
    }

    fn greedy(vectors: &[&[f32]], stop: f32) -> Vec<Vec<usize>> {
        let mut clusters: Vec<Vec<usize>> = (0..vectors.len()).map(|i| vec![i]).collect();
        loop {
            let linkage = |a: &[usize], b: &[usize]| {
                let total: f32 = a
                    .iter()
                    .flat_map(|&i| b.iter().map(move |&j| dot(vectors[i], vectors[j])))
                    .sum();
                total / (a.len() * b.len()) as f32
            };
            let mut top = (stop, None);
            for a in 0..clusters.len() {
                for b in a + 1..clusters.len() {
                    let score = linkage(&clusters[a], &clusters[b]);
                    if score >= top.0 {
                        top = (score, Some((a, b)));
                    }
                }
            }
            let Some((a, b)) = top.1 else {
                return clusters;
            };
            let moved = clusters.remove(b);
            clusters[a].extend(moved);
        }
    }

    fn sorted(mut clusters: Vec<Vec<usize>>) -> Vec<Vec<usize>> {
        clusters.iter_mut().for_each(|cluster| cluster.sort());
        clusters.sort();
        clusters
    }

    #[test]
    fn chain_clustering_matches_merging_the_closest_pair_first() {
        let mut seed = 7;
        for round in 0..30 {
            let vectors: Vec<Vec<f32>> = (0..40)
                .map(|i| {
                    let mut vector = voice(i % 4);
                    vector.iter_mut().for_each(|v| *v += random(&mut seed));
                    unit(&vector)
                })
                .collect();
            let views: Vec<&[f32]> = vectors.iter().map(Vec::as_slice).collect();
            let stop = 0.1 + 0.02 * round as f32;
            assert_eq!(
                sorted(agglomerate(&vectors, &[1; 40], 0, stop)),
                sorted(greedy(&views, stop)),
                "stop {stop}"
            );
        }
        assert!(agglomerate(&[], &[], 0, 0.5).is_empty());
    }

    #[test]
    fn long_meetings_cluster_a_bounded_sample() {
        let mut tracker = Tracker::default();
        for segment in 0..MAX_CLUSTERED + 500 {
            tracker.lines.push(Line {
                segment: segment as u64,
                seconds: 3.0,
                embedding: voice(segment % 3),
                voice: None,
                pinned: false,
                left: None,
            });
        }
        let changes = tracker.finish();
        assert_eq!(changes.len(), MAX_CLUSTERED + 500);
        let found: BTreeSet<_> = changes.iter().map(|(_, voice)| *voice).collect();
        assert_eq!(found.len(), 3);
    }
}
