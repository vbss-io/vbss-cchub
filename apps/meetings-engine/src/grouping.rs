use std::collections::{BTreeMap, BTreeSet};
use std::mem;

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
    embedding: Vec<f32>,
    voice: Option<u32>,
}

impl Line {
    fn weight(&self) -> f32 {
        self.seconds.max(0.1)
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

fn agglomerate(vectors: &[&[f32]], stop: f32) -> Vec<Vec<usize>> {
    let count = vectors.len();
    let mut similarity = vec![0.0f32; count * count];
    for a in 0..count {
        for b in a + 1..count {
            let score = dot(vectors[a], vectors[b]);
            similarity[a * count + b] = score;
            similarity[b * count + a] = score;
        }
    }
    let mut members: Vec<Vec<usize>> = (0..count).map(|i| vec![i]).collect();
    let mut open = vec![true; count];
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
        let others = (0..count).filter(|&j| open[j] && j != top);
        let nearest = best(previous.into_iter().chain(others).map(|j| (j, row[j])));
        match nearest {
            Some((next, score)) if score >= stop && Some(next) != previous => chain.push(next),
            Some((other, score)) if score >= stop => {
                let (keep, gone) = (top.min(other), top.max(other));
                let (kept, taken) = (members[keep].len() as f32, members[gone].len() as f32);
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
    pub fn add(&mut self, segment: u64, seconds: f32, embedding: Vec<f32>) -> Added {
        let before = self.voices();
        let voice = self.assign(seconds, &embedding);
        self.lines.push(Line {
            segment,
            seconds,
            embedding,
            voice,
        });
        if self.lines.len().is_multiple_of(REASSIGN_EVERY) {
            self.reassign();
        }
        Added {
            voice: self.lines.last().and_then(|line| line.voice),
            changes: self.changes_since(&before),
        }
    }

    pub fn finish(mut self) -> Vec<Change> {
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

    // Clustering again during the meeting spent a new number each time two alike voices
    // came apart, so meanwhile lines only move between the voices already there.
    fn reassign(&mut self) {
        for line in &mut self.lines {
            let scores = self
                .groups
                .iter()
                .map(|group| dot(&group.unit, &line.embedding));
            if let Some((k, _)) = best(scores.enumerate()).filter(|(_, s)| *s >= ASSIGN_SHORT) {
                line.voice = Some(self.groups[k].voice);
            }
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
        let scores = self
            .groups
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != changed)
            .map(|(i, group)| (i, dot(&group.unit, &self.groups[changed].unit)));
        let Some((other, _)) = best(scores).filter(|(_, score)| *score >= MERGE) else {
            return self.groups[changed].voice;
        };
        let (keep, gone) = (changed.min(other), changed.max(other));
        let gone = self.groups.remove(gone);
        let kept = &mut self.groups[keep];
        kept.add(&gone.sum, 1.0);
        let voice = kept.voice;
        for line in &mut self.lines {
            if line.voice == Some(gone.voice) {
                line.voice = Some(voice);
            }
        }
        voice
    }

    fn clustered_lines(&self) -> Vec<usize> {
        let eligible: Vec<usize> = (0..self.lines.len())
            .filter(|&i| self.lines[i].seconds >= CLUSTER_LINE_SECONDS)
            .collect();
        if eligible.len() <= MAX_CLUSTERED {
            return eligible;
        }
        (0..MAX_CLUSTERED)
            .map(|i| eligible[i * eligible.len() / MAX_CLUSTERED])
            .collect()
    }

    fn centres(&self) -> Vec<Vec<f32>> {
        let chosen = self.clustered_lines();
        let vectors: Vec<&[f32]> = chosen
            .iter()
            .map(|&i| self.lines[i].embedding.as_slice())
            .collect();
        agglomerate(&vectors, CLUSTER)
            .into_iter()
            .filter_map(|cluster| {
                let lines = cluster.iter().map(|&i| &self.lines[chosen[i]]);
                let spoken: f32 = lines.clone().map(|line| line.seconds).sum();
                if spoken < CLUSTER_VOICE_SECONDS {
                    return None;
                }
                let mut sum = vec![0.0; vectors[0].len()];
                lines.for_each(|line| {
                    add(&mut sum, &line.embedding, line.seconds.min(WEIGHT_SECONDS));
                });
                Some(sum)
            })
            .collect()
    }

    // A cluster takes over a number only when it holds most of the speech that number had,
    // so a number never moves to another person.
    fn inherited(&self, nearest: &[Option<usize>], clusters: usize) -> Vec<Option<u32>> {
        let mut total: BTreeMap<u32, f32> = BTreeMap::new();
        let mut shared: BTreeMap<(u32, usize), f32> = BTreeMap::new();
        for (line, cluster) in self.lines.iter().zip(nearest) {
            let Some(voice) = line.voice else { continue };
            *total.entry(voice).or_default() += line.weight();
            if let Some(cluster) = cluster {
                *shared.entry((voice, *cluster)).or_default() += line.weight();
            }
        }
        let mut shared: Vec<_> = shared.into_iter().collect();
        shared.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut numbers = vec![None; clusters];
        for ((voice, cluster), weight) in shared {
            if numbers[cluster].is_none() && 2.0 * weight > total[&voice] {
                numbers[cluster] = Some(voice);
            }
        }
        numbers
    }

    // A voice heard too little to form a cluster keeps its number and its lines.
    fn unclaimed(&self, nearest: &[Option<usize>], taken: &[Option<u32>]) -> BTreeSet<u32> {
        self.groups
            .iter()
            .map(|group| group.voice)
            .filter(|voice| !taken.contains(&Some(*voice)))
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
        let centres = self.centres();
        if centres.is_empty() {
            return;
        }
        let units: Vec<Vec<f32>> = centres.iter().map(|sum| unit(sum)).collect();
        let nearest: Vec<Option<usize>> = self
            .lines
            .iter()
            .map(|line| {
                let scores = units.iter().map(|centre| dot(centre, &line.embedding));
                best(scores.enumerate())
                    .filter(|(_, score)| *score >= ASSIGN_SHORT)
                    .map(|(cluster, _)| cluster)
            })
            .collect();
        let mut numbers = self.inherited(&nearest, centres.len());
        let kept = self.unclaimed(&nearest, &numbers);
        for (i, cluster) in nearest.iter().enumerate() {
            self.lines[i].voice = match cluster {
                Some(cluster) => Some(match numbers[*cluster] {
                    Some(voice) => voice,
                    None => *numbers[*cluster].insert(self.issue()),
                }),
                None => self.lines[i].voice.filter(|voice| kept.contains(voice)),
            };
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
        let split = [Some(0), Some(0), Some(1), Some(1)];
        assert_eq!(tracker.inherited(&split, 2), [None, None]);
        let mostly = [Some(1), Some(1), Some(1), Some(0)];
        assert_eq!(tracker.inherited(&mostly, 2), [None, Some(1)]);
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
                sorted(agglomerate(&views, stop)),
                sorted(greedy(&views, stop)),
                "stop {stop}"
            );
        }
        assert!(agglomerate(&[], 0.5).is_empty());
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
            });
        }
        assert_eq!(tracker.clustered_lines().len(), MAX_CLUSTERED);
        let changes = tracker.finish();
        assert_eq!(changes.len(), MAX_CLUSTERED + 500);
        let found: BTreeSet<_> = changes.iter().map(|(_, voice)| *voice).collect();
        assert_eq!(found.len(), 3);
    }
}
