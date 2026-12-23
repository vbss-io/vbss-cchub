const JITTER: u64 = 1_600;

#[derive(Default)]
pub struct Timeline {
    position: u64,
}

impl Timeline {
    pub fn advance(&mut self, samples: usize) {
        self.position += samples as u64;
    }

    pub fn seek(&mut self, position: u64) {
        self.position = position;
    }

    pub fn missing_before(&self, packet_start: u64) -> usize {
        let gap = packet_start.saturating_sub(self.position);
        if gap > JITTER {
            gap as usize
        } else {
            0
        }
    }

    pub fn missing_until(&self, now: u64) -> usize {
        now.saturating_sub(self.position + JITTER) as usize
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn continuous_packets_need_no_silence() {
        let mut timeline = Timeline::default();
        for packet in 0..100u64 {
            assert_eq!(timeline.missing_before(packet * 160 + 40), 0);
            timeline.advance(160);
        }
        assert_eq!(timeline.position, 16_000);
    }

    #[test]
    fn a_hole_between_packets_becomes_silence() {
        let mut timeline = Timeline::default();
        timeline.advance(160);
        assert_eq!(timeline.missing_before(16_160), 16_000);
    }

    #[test]
    fn the_clock_moves_while_no_packets_arrive() {
        let mut timeline = Timeline::default();
        assert_eq!(timeline.missing_until(1_000), 0);
        for now in (0..=48_000).step_by(160) {
            let missing = timeline.missing_until(now);
            timeline.advance(missing);
        }
        assert_eq!(timeline.position, 46_400);
    }

    #[test]
    fn late_packets_after_filled_silence_do_not_add_more() {
        let mut timeline = Timeline::default();
        timeline.advance(5_000);
        assert_eq!(timeline.missing_before(4_000), 0);
        timeline.advance(160);
        assert_eq!(timeline.missing_until(5_200), 0);
    }

    #[test]
    fn seeking_restarts_from_the_wall_clock() {
        let mut timeline = Timeline::default();
        timeline.seek(80_000);
        assert_eq!(timeline.missing_before(80_100), 0);
    }
}
