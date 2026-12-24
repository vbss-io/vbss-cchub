use crate::audio::SAMPLE_RATE;
use std::f64::consts::PI;

pub const BINS: usize = 80;
const FRAME: usize = 400;
const SHIFT: usize = 160;
const FFT: usize = 512;
const SPECTRUM: usize = FFT / 2;
const PREEMPHASIS: f32 = 0.97;
const LOWEST_HZ: f64 = 20.0;

struct Filter {
    first: usize,
    weights: Vec<f32>,
}

// The voice model was evaluated with these exact Kaldi-style settings.
pub struct Fbank {
    window: Vec<f32>,
    filters: Vec<Filter>,
    twiddles: Vec<(f32, f32)>,
}

fn mel(hertz: f64) -> f64 {
    1127.0 * (1.0 + hertz / 700.0).ln()
}

fn filters() -> Vec<Filter> {
    let low = mel(LOWEST_HZ);
    let delta = (mel(SAMPLE_RATE as f64 / 2.0) - low) / (BINS + 1) as f64;
    let points: Vec<f64> = (0..SPECTRUM)
        .map(|k| mel(k as f64 * SAMPLE_RATE as f64 / FFT as f64))
        .collect();
    (0..BINS)
        .map(|bin| {
            let left = low + bin as f64 * delta;
            let weight = |point: &f64| {
                let up = (point - left) / delta;
                let down = (left + 2.0 * delta - point) / delta;
                up.min(down).max(0.0) as f32
            };
            let first = points.iter().position(|p| weight(p) > 0.0).unwrap_or(0);
            let weights = points[first..]
                .iter()
                .map(weight)
                .take_while(|w| *w > 0.0)
                .collect();
            Filter { first, weights }
        })
        .collect()
}

impl Fbank {
    pub fn new() -> Self {
        let window = (0..FRAME)
            .map(|i| {
                let hann = 0.5 - 0.5 * (2.0 * PI * i as f64 / (FRAME - 1) as f64).cos();
                hann.powf(0.85) as f32
            })
            .collect();
        let twiddles = (0..SPECTRUM)
            .map(|k| {
                let (sin, cos) = (-2.0 * PI * k as f64 / FFT as f64).sin_cos();
                (cos as f32, sin as f32)
            })
            .collect();
        Fbank {
            window,
            filters: filters(),
            twiddles,
        }
    }

    fn transform(&self, real: &mut [f32; FFT], imaginary: &mut [f32; FFT]) {
        let shift = usize::BITS - FFT.trailing_zeros();
        for i in 0..FFT {
            let j = i.reverse_bits() >> shift;
            if i < j {
                real.swap(i, j);
            }
        }
        let mut size = 2;
        while size <= FFT {
            let half = size / 2;
            for start in (0..FFT).step_by(size) {
                for k in 0..half {
                    let (cos, sin) = self.twiddles[k * (FFT / size)];
                    let (a, b) = (start + k, start + k + half);
                    let re = real[b] * cos - imaginary[b] * sin;
                    let im = real[b] * sin + imaginary[b] * cos;
                    real[b] = real[a] - re;
                    imaginary[b] = imaginary[a] - im;
                    real[a] += re;
                    imaginary[a] += im;
                }
            }
            size *= 2;
        }
    }

    pub fn features(&self, audio: &[f32]) -> Vec<f32> {
        if audio.len() < FRAME {
            return Vec::new();
        }
        let frames = 1 + (audio.len() - FRAME) / SHIFT;
        let mut features = Vec::with_capacity(frames * BINS);
        for index in 0..frames {
            let mut real = [0.0f32; FFT];
            let mut imaginary = [0.0f32; FFT];
            let frame = &mut real[..FRAME];
            frame.copy_from_slice(&audio[index * SHIFT..][..FRAME]);
            let mean = frame.iter().sum::<f32>() / FRAME as f32;
            frame.iter_mut().for_each(|s| *s -= mean);
            for i in (1..FRAME).rev() {
                frame[i] -= PREEMPHASIS * frame[i - 1];
            }
            frame[0] -= PREEMPHASIS * frame[0];
            frame
                .iter_mut()
                .zip(&self.window)
                .for_each(|(s, w)| *s *= w);
            self.transform(&mut real, &mut imaginary);
            features.extend(self.filters.iter().map(|filter| {
                let energy: f32 = filter
                    .weights
                    .iter()
                    .enumerate()
                    .map(|(offset, weight)| {
                        let k = filter.first + offset;
                        weight * (real[k] * real[k] + imaginary[k] * imaginary[k])
                    })
                    .sum();
                energy.max(f32::EPSILON).ln()
            }));
        }
        for bin in 0..BINS {
            let column = || features.iter().skip(bin).step_by(BINS);
            let mean = column().sum::<f32>() / frames as f32;
            features
                .iter_mut()
                .skip(bin)
                .step_by(BINS)
                .for_each(|value| *value -= mean);
        }
        features
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reference_signal() -> Vec<f32> {
        let mut state = 1u64;
        (0..4_000)
            .map(|n| {
                state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
                let noise = state as f64 / 2_147_483_648.0 - 0.5;
                let ramp = if n < 2_000 { 1.0 } else { 0.25 };
                let tone = |hertz: f64| (2.0 * PI * hertz * n as f64 / 16_000.0).sin();
                (ramp * (0.3 * tone(220.0) + 0.2 * tone(1_375.0) + 0.05 * noise)) as f32
            })
            .collect()
    }

    #[test]
    fn matches_the_reference_features() {
        let features = Fbank::new().features(&reference_signal());
        assert_eq!(features.len(), 23 * BINS);
        for (frame, bin, expected) in [
            (0, 0, 2.61313),
            (0, 4, 1.22197),
            (0, 40, 0.03531),
            (0, 79, 1.50712),
            (7, 12, 1.45121),
            (11, 30, 3.91615),
            (11, 61, 1.23077),
            (22, 2, -1.79112),
            (22, 55, -0.73993),
        ] {
            let value: f32 = features[frame * BINS + bin];
            assert!(
                (value - expected).abs() < 0.001,
                "frame {frame} bin {bin}: {value} != {expected}"
            );
        }
    }

    #[test]
    fn needs_one_whole_frame_and_survives_silence() {
        let fbank = Fbank::new();
        assert!(fbank.features(&[]).is_empty());
        assert!(fbank.features(&[0.1; FRAME - 1]).is_empty());
        let silence = fbank.features(&[0.0; FRAME]);
        assert_eq!(silence.len(), BINS);
        assert!(silence.iter().all(|value| *value == 0.0));
    }
}
