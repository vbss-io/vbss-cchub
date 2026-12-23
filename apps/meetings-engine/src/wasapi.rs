use crate::audio::{Layout, SampleFormat, SAMPLE_RATE};
use crate::source::{Clock, Device, Packet, Stream};
use std::ptr;
use std::slice;
use std::time::Duration;
use windows::core::{Error, Result as WinResult, PWSTR};
use windows::Win32::Foundation::{ERROR_NOT_FOUND, E_ACCESSDENIED};
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator,
    MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR,
    AUDCLNT_E_DEVICE_INVALIDATED, AUDCLNT_E_DEVICE_IN_USE, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED,
};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThread, SetPriorityClass, SetThreadPriority,
    ABOVE_NORMAL_PRIORITY_CLASS, THREAD_PRIORITY_HIGHEST,
};

const BUFFER_100NS: i64 = 20_000_000;
const UNITS_PER_SECOND: u64 = 10_000_000;
const MAX_PACKET_AGE_SAMPLES: u64 = 3 * SAMPLE_RATE as u64;
const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;

// Inference threads meet at a barrier for every tensor, so on a busy PC one preempted
// thread stalls all of them: at normal priority a 5 s utterance took up to 50 s.
pub fn prefer_this_process() {
    let _ = unsafe { SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS) };
}

fn performance_time() -> u64 {
    let (mut counter, mut frequency) = (0i64, 1i64);
    unsafe {
        let _ = QueryPerformanceCounter(&mut counter);
        let _ = QueryPerformanceFrequency(&mut frequency);
    }
    (i128::from(counter) * i128::from(UNITS_PER_SECOND) / i128::from(frequency)) as u64
}

#[derive(Clone, Copy)]
pub struct SystemClock {
    origin: u64,
}

impl SystemClock {
    pub fn starting_now() -> Self {
        SystemClock {
            origin: performance_time(),
        }
    }

    fn position_of(&self, time: u64) -> u64 {
        time.saturating_sub(self.origin) * SAMPLE_RATE as u64 / UNITS_PER_SECOND
    }
}

impl Clock for SystemClock {
    fn now(&self) -> u64 {
        self.position_of(performance_time())
    }

    fn wait(&self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

fn packet_start(reported: Option<u64>, now: u64) -> u64 {
    reported
        .filter(|start| *start <= now && now - start <= MAX_PACKET_AGE_SAMPLES)
        .unwrap_or(now)
}

unsafe fn take_string(value: PWSTR) -> String {
    let text = unsafe { value.to_string() }.unwrap_or_default();
    unsafe { CoTaskMemFree(Some(value.as_ptr().cast())) };
    text
}

unsafe fn read_layout(format: *const WAVEFORMATEX) -> Option<Layout> {
    let base = unsafe { ptr::read_unaligned(format) };
    let tag = if base.wFormatTag == WAVE_FORMAT_EXTENSIBLE {
        let extended = unsafe { ptr::read_unaligned(format.cast::<WAVEFORMATEXTENSIBLE>()) };
        let sub_format = extended.SubFormat;
        sub_format.data1 as u16
    } else {
        base.wFormatTag
    };
    let layout = Layout {
        format: SampleFormat::from_wave(tag, base.wBitsPerSample)?,
        channels: usize::from(base.nChannels),
        rate: base.nSamplesPerSec as usize,
    };
    (layout.channels > 0 && layout.rate > 0).then_some(layout)
}

fn describe(error: &Error, loopback: bool) -> String {
    let device = if loopback { "playback" } else { "microphone" };
    let code = error.code();
    if code == E_ACCESSDENIED && !loopback {
        "Windows privacy settings block microphone access for desktop apps".into()
    } else if code == ERROR_NOT_FOUND.to_hresult() {
        format!("no {device} device is connected")
    } else if code == AUDCLNT_E_DEVICE_INVALIDATED {
        format!("the {device} device was removed or reconfigured")
    } else if code == AUDCLNT_E_DEVICE_IN_USE {
        format!("another app has exclusive use of the {device} device")
    } else {
        format!("the {device} device failed with code {:#010x}", code.0)
    }
}

pub struct Endpoint {
    clock: SystemClock,
    loopback: bool,
}

impl Endpoint {
    pub fn microphone(clock: SystemClock) -> Self {
        Endpoint {
            clock,
            loopback: false,
        }
    }

    pub fn loopback(clock: SystemClock) -> Self {
        Endpoint {
            clock,
            loopback: true,
        }
    }

    fn connect(&self) -> WinResult<Option<WasapiStream>> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let device = default_device(&enumerator, self.loopback)?;
            let id = take_string(device.GetId()?);
            let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
            let format = client.GetMixFormat()?;
            let layout = read_layout(format);
            let flags = if self.loopback {
                AUDCLNT_STREAMFLAGS_LOOPBACK
            } else {
                0
            };
            let initialized = client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                flags,
                BUFFER_100NS,
                0,
                format,
                None,
            );
            CoTaskMemFree(Some(format.cast()));
            initialized?;
            let Some(layout) = layout else {
                return Ok(None);
            };
            let capture: IAudioCaptureClient = client.GetService()?;
            client.Start()?;
            Ok(Some(WasapiStream {
                clock: self.clock,
                loopback: self.loopback,
                enumerator,
                id,
                client,
                capture,
                layout,
            }))
        }
    }
}

impl Device for Endpoint {
    fn open(&mut self) -> Result<Box<dyn Stream>, String> {
        match self.connect() {
            Ok(Some(stream)) => Ok(Box::new(stream)),
            Ok(None) => Err("the audio device uses an unsupported sample format".into()),
            Err(error) => Err(describe(&error, self.loopback)),
        }
    }
}

fn default_device(enumerator: &IMMDeviceEnumerator, loopback: bool) -> WinResult<IMMDevice> {
    let flow = if loopback { eRender } else { eCapture };
    unsafe { enumerator.GetDefaultAudioEndpoint(flow, eConsole) }
}

struct WasapiStream {
    clock: SystemClock,
    loopback: bool,
    enumerator: IMMDeviceEnumerator,
    id: String,
    client: IAudioClient,
    capture: IAudioCaptureClient,
    layout: Layout,
}

impl WasapiStream {
    fn read_packet(&self) -> WinResult<Option<Packet>> {
        unsafe {
            if self.capture.GetNextPacketSize()? == 0 {
                return Ok(None);
            }
            let mut data = ptr::null_mut();
            let (mut frames, mut flags, mut time) = (0u32, 0u32, 0u64);
            self.capture
                .GetBuffer(&mut data, &mut frames, &mut flags, None, Some(&mut time))?;
            let count = frames as usize;
            let samples = if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                vec![0.0; count]
            } else {
                self.layout.to_mono(slice::from_raw_parts(
                    data,
                    count * self.layout.frame_bytes(),
                ))
            };
            self.capture.ReleaseBuffer(frames)?;

            let trusted = flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 == 0;
            let length = (count * SAMPLE_RATE / self.layout.rate) as u64;
            Ok(Some(Packet {
                start: packet_start(
                    trusted.then(|| self.clock.position_of(time)),
                    self.clock.now().saturating_sub(length),
                ),
                samples,
            }))
        }
    }
}

impl Stream for WasapiStream {
    fn rate(&self) -> usize {
        self.layout.rate
    }

    fn read(&mut self) -> Result<Vec<Packet>, String> {
        let mut packets = Vec::new();
        while let Some(packet) = self
            .read_packet()
            .map_err(|error| describe(&error, self.loopback))?
        {
            packets.push(packet);
        }
        Ok(packets)
    }

    fn is_default(&self) -> bool {
        default_device(&self.enumerator, self.loopback)
            .and_then(|device| unsafe { device.GetId() })
            .map_or(true, |id| unsafe { take_string(id) } == self.id)
    }
}

impl Drop for WasapiStream {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn untrusted_packet_times_fall_back_to_the_clock() {
        assert_eq!(packet_start(Some(900), 1_000), 900);
        assert_eq!(packet_start(Some(1_100), 1_000), 1_000);
        assert_eq!(packet_start(Some(0), 100_000), 100_000);
        assert_eq!(packet_start(None, 1_000), 1_000);
    }

    #[test]
    fn clock_counts_16_khz_samples_from_its_origin() {
        let clock = SystemClock { origin: 1_000 };
        assert_eq!(clock.position_of(1_000 + UNITS_PER_SECOND), 16_000);
        assert_eq!(clock.position_of(0), 0);
        let live = SystemClock::starting_now();
        live.wait(Duration::from_millis(50));
        assert!((700..8_000).contains(&live.now()));
    }

    #[test]
    fn reads_plain_and_extensible_formats() {
        let mut format = WAVEFORMATEXTENSIBLE::default();
        format.Format.wFormatTag = 1;
        format.Format.nChannels = 2;
        format.Format.nSamplesPerSec = 44_100;
        format.Format.wBitsPerSample = 16;
        let read =
            |format: &WAVEFORMATEXTENSIBLE| unsafe { read_layout(ptr::from_ref(format).cast()) };
        let layout = read(&format).unwrap();
        assert_eq!(layout.format, SampleFormat::Pcm16);
        assert_eq!((layout.channels, layout.rate), (2, 44_100));

        format.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
        format.Format.wBitsPerSample = 32;
        format.SubFormat.data1 = 3;
        assert_eq!(read(&format).unwrap().format, SampleFormat::Float32);
        format.SubFormat.data1 = 9;
        assert_eq!(read(&format), None);
    }

    #[test]
    fn explains_device_failures_in_plain_english() {
        let explain = |code, loopback| describe(&Error::from(code), loopback);
        assert!(explain(E_ACCESSDENIED, false).contains("privacy"));
        assert!(explain(E_ACCESSDENIED, true).contains("0x80070005"));
        assert_eq!(
            explain(ERROR_NOT_FOUND.to_hresult(), false),
            "no microphone device is connected"
        );
        assert!(explain(AUDCLNT_E_DEVICE_INVALIDATED, true).contains("removed"));
        assert!(explain(AUDCLNT_E_DEVICE_IN_USE, true).contains("exclusive"));
    }
}
