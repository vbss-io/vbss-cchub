use std::f64::consts::PI;
use std::time::{Duration, Instant};

pub const SAMPLE_RATE: usize = 16_000;
const ZERO_CROSSINGS: f64 = 16.0;
const PASSBAND: f64 = 0.94;
const LEVEL_INTERVAL: Duration = Duration::from_millis(250);

pub fn samples_to_ms(samples: u64) -> u64 {
    samples * 1_000 / SAMPLE_RATE as u64
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SampleFormat {
    Pcm16,
    Pcm24,
    Pcm32,
    Float32,
}

impl SampleFormat {
    pub fn from_wave(tag: u16, bits: u16) -> Option<Self> {
        match (tag, bits) {
            (1, 16) => Some(SampleFormat::Pcm16),
            (1, 24) => Some(SampleFormat::Pcm24),
            (1, 32) => Some(SampleFormat::Pcm32),
            (3, 32) => Some(SampleFormat::Float32),
            _ => None,
        }
    }

    fn bytes(self) -> usize {
        match self {
            SampleFormat::Pcm16 => 2,
            SampleFormat::Pcm24 => 3,
            SampleFormat::Pcm32 | SampleFormat::Float32 => 4,
        }
    }

    fn decode(self, raw: &[u8]) -> f32 {
        match self {
            SampleFormat::Pcm16 => f32::from(i16::from_le_bytes([raw[0], raw[1]])) / 32_768.0,
            SampleFormat::Pcm24 => {
                i32::from_le_bytes([0, raw[0], raw[1], raw[2]]) as f32 / 2_147_483_648.0
            }
            SampleFormat::Pcm32 => {
                i32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as f32 / 2_147_483_648.0
            }
            SampleFormat::Float32 => {
                let value = f32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]);
                if value.is_finite() {
                    value
                } else {
                    0.0
                }
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Layout {
    pub format: SampleFormat,
    pub channels: usize,
    pub rate: usize,
}

impl Layout {
    pub fn frame_bytes(&self) -> usize {
        self.format.bytes() * self.channels
    }

    // Speech apps render to the front left/right pair; averaging every channel of a
    // surround endpoint would attenuate it by the number of silent speakers.
    pub fn to_mono(self, bytes: &[u8]) -> Vec<f32> {
        let used = self.channels.min(2);
        bytes
            .chunks_exact(self.frame_bytes())
            .map(|frame| {
                frame
                    .chunks_exact(self.format.bytes())
                    .take(used)
                    .map(|raw| self.format.decode(raw))
                    .sum::<f32>()
                    / used as f32
            })
            .collect()
    }
}

fn gcd(a: usize, b: usize) -> usize {
    if b == 0 {
        a
    } else {
        gcd(b, a % b)
    }
}

fn windowed_sinc(distance: f64, half: f64, cutoff: f64) -> f64 {
    if distance.abs() >= half {
        return 0.0;
    }
    let x = PI * cutoff * distance;
    let sinc = if x.abs() < 1e-9 { 1.0 } else { x.sin() / x };
    let t = PI * distance / half;
    sinc * (0.42 + 0.5 * t.cos() + 0.08 * (2.0 * t).cos())
}

pub struct Resampler {
    up: usize,
    down: usize,
    taps: usize,
    kernel: Vec<f32>,
    history: Vec<f32>,
    cursor: usize,
}

impl Resampler {
    pub fn new(input_rate: usize) -> Self {
        let divisor = gcd(SAMPLE_RATE, input_rate);
        let (up, down) = (SAMPLE_RATE / divisor, input_rate / divisor);
        let bandwidth = (up as f64 / down as f64).min(1.0);
        let half = (ZERO_CROSSINGS / bandwidth).ceil() as usize;
        let taps = half * 2;
        let mut kernel = Vec::with_capacity(up * taps);
        for phase in 0..up {
            let offset = phase as f64 / up as f64;
            let row: Vec<f64> = (0..taps)
                .map(|tap| {
                    let distance = tap as f64 - (half - 1) as f64 - offset;
                    windowed_sinc(distance, half as f64, bandwidth * PASSBAND)
                })
                .collect();
            let gain: f64 = row.iter().sum();
            kernel.extend(row.iter().map(|weight| (weight / gain) as f32));
        }
        Resampler {
            up,
            down,
            taps,
            kernel,
            history: vec![0.0; half - 1],
            cursor: 0,
        }
    }

    pub fn push(&mut self, input: &[f32]) -> Vec<f32> {
        if self.up == self.down {
            return input.to_vec();
        }
        self.history.extend_from_slice(input);
        let mut output = Vec::with_capacity(input.len() * self.up / self.down + 1);
        while self.cursor / self.up + self.taps <= self.history.len() {
            let base = self.cursor / self.up;
            let row = (self.cursor % self.up) * self.taps;
            let weights = &self.kernel[row..row + self.taps];
            let window = &self.history[base..base + self.taps];
            output.push(window.iter().zip(weights).map(|(x, w)| x * w).sum());
            self.cursor += self.down;
        }
        let consumed = (self.cursor / self.up).min(self.history.len());
        self.history.drain(..consumed);
        self.cursor -= consumed * self.up;
        output
    }
}

#[derive(Default)]
pub struct LevelMeter {
    energy: f64,
    count: usize,
    last: Option<Instant>,
}

impl LevelMeter {
    pub fn push(&mut self, samples: &[f32], now: Instant) -> Option<f32> {
        self.energy += samples.iter().map(|s| f64::from(s * s)).sum::<f64>();
        self.count += samples.len();
        let last = *self.last.get_or_insert(now);
        if self.count == 0 || now.duration_since(last) < LEVEL_INTERVAL {
            return None;
        }
        let rms = (self.energy / self.count as f64).sqrt() as f32;
        *self = LevelMeter {
            last: Some(now),
            ..LevelMeter::default()
        };
        Some(rms)
    }
}

fn u16_at(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

fn u32_at(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

fn parse_wav(bytes: &[u8]) -> Option<(Layout, &[u8])> {
    if bytes.get(..4)? != b"RIFF" || bytes.get(8..12)? != b"WAVE" {
        return None;
    }
    let mut offset = 12;
    let mut layout = None;
    loop {
        let id = bytes.get(offset..offset + 4)?;
        let size = u32_at(bytes, offset + 4)? as usize;
        let body = &bytes[offset + 8..];
        let body = &body[..size.min(body.len())];
        if id == b"fmt " {
            let channels = usize::from(u16_at(body, 2)?);
            let rate = u32_at(body, 4)? as usize;
            if channels == 0 || rate == 0 {
                return None;
            }
            layout = Some(Layout {
                format: SampleFormat::from_wave(u16_at(body, 0)?, u16_at(body, 14)?)?,
                channels,
                rate,
            });
        } else if id == b"data" {
            return Some((layout?, body));
        }
        offset += 8 + size + size % 2;
    }
}

pub fn decode_wav(bytes: &[u8]) -> Result<Vec<f32>, String> {
    let (layout, data) =
        parse_wav(bytes).ok_or("not a supported WAV file (PCM 16/24/32 or float 32)")?;
    Ok(Resampler::new(layout.rate).push(&layout.to_mono(data)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(rate: usize, frequency: f64, samples: usize) -> Vec<f32> {
        (0..samples)
            .map(|n| (2.0 * PI * frequency * n as f64 / rate as f64).sin() as f32)
            .collect()
    }

    fn rms(samples: &[f32]) -> f32 {
        (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
    }

    fn wav(tag: u16, channels: u16, rate: u32, bits: u16, data: &[u8]) -> Vec<u8> {
        let mut bytes = b"RIFF\0\0\0\0WAVELIST\x03\0\0\0abc\0fmt \x10\0\0\0".to_vec();
        bytes.extend(tag.to_le_bytes());
        bytes.extend(channels.to_le_bytes());
        bytes.extend(rate.to_le_bytes());
        bytes.extend([0; 6]);
        bytes.extend(bits.to_le_bytes());
        bytes.extend(b"data");
        bytes.extend((data.len() as u32).to_le_bytes());
        bytes.extend(data);
        bytes
    }

    #[test]
    fn decodes_every_supported_sample_format() {
        let mono = |format| Layout {
            format,
            channels: 1,
            rate: 16_000,
        };
        assert_eq!(mono(SampleFormat::Pcm16).to_mono(&[0, 0x40]), [0.5]);
        assert_eq!(mono(SampleFormat::Pcm24).to_mono(&[0, 0, 0xC0]), [-0.5]);
        assert_eq!(mono(SampleFormat::Pcm32).to_mono(&[0, 0, 0, 0x40]), [0.5]);
        let float = [0.25f32.to_le_bytes(), f32::NAN.to_le_bytes()].concat();
        assert_eq!(mono(SampleFormat::Float32).to_mono(&float), [0.25, 0.0]);
        assert_eq!(SampleFormat::from_wave(3, 64), None);
    }

    #[test]
    fn mixes_the_front_pair_and_ignores_other_speakers() {
        let layout = Layout {
            format: SampleFormat::Float32,
            channels: 6,
            rate: 48_000,
        };
        let frame: Vec<u8> = [0.4f32, 0.2, 0.9, 0.9, 0.9, 0.9]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        let mono = layout.to_mono(&frame);
        assert_eq!(mono.len(), 1);
        assert!((mono[0] - 0.3).abs() < 1e-6);
    }

    #[test]
    fn resampling_keeps_length_and_speech_band_level() {
        for rate in [8_000, 44_100, 48_000, 96_000] {
            let output = Resampler::new(rate).push(&tone(rate, 1_000.0, rate));
            assert!(
                (15_950..=16_000).contains(&output.len()),
                "{rate}: {}",
                output.len()
            );
            let level = rms(&output[200..15_800]);
            assert!(
                (level - std::f32::consts::FRAC_1_SQRT_2).abs() < 0.01,
                "{rate}: {level}"
            );
        }
    }

    #[test]
    fn resampling_stays_aligned_with_the_input() {
        let output = Resampler::new(48_000).push(&tone(48_000, 500.0, 48_000));
        let expected = tone(16_000, 500.0, output.len());
        for n in 200..output.len() - 200 {
            assert!((output[n] - expected[n]).abs() < 0.01, "sample {n}");
        }
    }

    #[test]
    fn resampling_removes_content_above_the_new_nyquist() {
        let output = Resampler::new(48_000).push(&tone(48_000, 11_000.0, 48_000));
        assert!(rms(&output[200..15_800]) < 0.001);
    }

    #[test]
    fn resampling_does_not_depend_on_packet_sizes() {
        let input = tone(44_100, 700.0, 10_000);
        let whole = Resampler::new(44_100).push(&input);
        let mut resampler = Resampler::new(44_100);
        let mut pieces = Vec::new();
        for (n, chunk) in input.chunks(441).enumerate() {
            let (left, right) = chunk.split_at(n % chunk.len());
            pieces.extend(resampler.push(left));
            pieces.extend(resampler.push(right));
        }
        assert_eq!(whole, pieces);
    }

    #[test]
    fn native_rate_passes_through() {
        let input = tone(16_000, 300.0, 100);
        assert_eq!(Resampler::new(16_000).push(&input), input);
    }

    #[test]
    fn reports_level_at_most_four_times_per_second() {
        let start = Instant::now();
        let mut meter = LevelMeter::default();
        let mut levels = Vec::new();
        for step in 0..=100 {
            levels.extend(meter.push(&[0.5; 160], start + Duration::from_millis(step * 10)));
        }
        assert_eq!(levels, [0.5; 4]);
    }

    #[test]
    fn reads_wav_skipping_unknown_chunks() {
        let samples = decode_wav(&wav(1, 2, 16_000, 16, &[0, 0x40, 0, 0x40, 0, 0, 0, 0])).unwrap();
        assert_eq!(samples, [0.5, 0.0]);
    }

    #[test]
    fn rejects_unsupported_or_truncated_wav() {
        assert!(decode_wav(b"RIFF").is_err());
        assert!(decode_wav(b"nope").is_err());
        assert!(decode_wav(&wav(6, 1, 8_000, 8, &[0])).is_err());
        assert!(decode_wav(&wav(1, 0, 8_000, 16, &[0])).is_err());
        assert!(decode_wav(&wav(1, 1, 8_000, 16, &[])[..40]).is_err());
    }

    #[test]
    fn converts_samples_to_milliseconds() {
        assert_eq!(samples_to_ms(24_000), 1_500);
    }
}
