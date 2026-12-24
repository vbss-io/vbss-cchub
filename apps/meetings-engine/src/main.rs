mod args;
mod audio;
mod fbank;
mod grouping;
mod native;
mod onnx;
mod protocol;
mod segmenter;
mod session;
mod source;
mod timeline;
mod voices;
mod wasapi;

use args::{Input, RunOptions};
use native::Engine;
use onnx::OnnxEmbedder;
use protocol::{Channel, Emitter, Event};
use session::{ChannelInput, Outcome, Session, Source};
use source::{run_wav, DeviceSource};
use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::mpsc::channel;
use std::sync::Arc;
use std::thread;
use std::time::Instant;
use voices::{Embed, VoiceQueue};
use wasapi::{Endpoint, SystemClock};

const EXIT_FAILURE: u8 = 1;
const EXIT_USAGE: u8 = 2;

enum Prepared {
    Device,
    Wav(Vec<f32>),
}

struct Failure {
    code: &'static str,
    message: String,
}

fn failure(code: &'static str) -> impl Fn(String) -> Failure {
    move |message| Failure { code, message }
}

fn prepare(input: Input) -> Result<Prepared, String> {
    match input {
        Input::Device => Ok(Prepared::Device),
        Input::Wav(path) => std::fs::read(&path)
            .map_err(|error| error.to_string())
            .and_then(|bytes| audio::decode_wav(&bytes))
            .map(Prepared::Wav),
    }
}

fn build_source(
    session: &Session,
    channel: Channel,
    prepared: Prepared,
    clock: SystemClock,
    fast: bool,
) -> Source {
    let switch = session.switch.clone();
    let emitter = session.emitter.clone();
    match prepared {
        Prepared::Wav(samples) => {
            Box::new(move |output| run_wav(&samples, fast, &clock, &switch, &output))
        }
        Prepared::Device => Box::new(move |output| {
            let endpoint = match channel {
                Channel::Me => Endpoint::microphone(clock),
                Channel::Others => Endpoint::loopback(clock),
            };
            DeviceSource {
                channel,
                device: Box::new(endpoint),
                clock: &clock,
                switch: &switch,
                emitter: &emitter,
                output,
            }
            .run();
        }),
    }
}

fn start_voices(
    runtime: Option<PathBuf>,
    model: Option<PathBuf>,
    emitter: &Arc<Emitter>,
) -> Option<VoiceQueue> {
    match (runtime, model) {
        (Some(runtime), Some(model)) => Some(VoiceQueue::start(
            Box::new(move || {
                OnnxEmbedder::load(&runtime, &model)
                    .map(|embedder| Box::new(embedder) as Box<dyn Embed>)
            }),
            emitter.clone(),
        )),
        (None, None) => None,
        _ => {
            voices::unavailable(emitter, "--voices-runtime and --voices-model go together");
            None
        }
    }
}

fn run(options: RunOptions, emitter: &Arc<Emitter>, started: Instant) -> Result<(), Failure> {
    let (control, controls) = channel();
    let commands = control.clone();
    thread::spawn(move || session::read_commands(std::io::stdin().lock(), &commands));

    let session = Session::new(emitter.clone());
    let engine_failure = failure("engine_load_failed");
    wasapi::prefer_this_process();
    native::restrict_library_search().map_err(&engine_failure)?;
    let engine = Engine::load(&options.engine_dir).map_err(&engine_failure)?;

    let mut prepared = Vec::new();
    let inputs = [
        (Channel::Me, options.mic),
        (Channel::Others, options.system),
    ];
    for (channel, input) in inputs {
        if let Some(input) = input {
            let input = prepare(input).map_err(failure("input_failed"))?;
            let detector = engine
                .detector(&options.vad)
                .map_err(failure("model_load_failed"))?;
            prepared.push((channel, input, detector));
        }
    }
    let recognizer = engine
        .recognizer(&options.model, options.threads, session.deadline.clone())
        .map_err(failure("model_load_failed"))?;

    let clock = SystemClock::starting_now();
    emitter.emit(&Event::Ready {
        load_ms: started.elapsed().as_millis() as u64,
    });
    let voices = prepared
        .iter()
        .any(|(channel, ..)| *channel == Channel::Others)
        .then(|| start_voices(options.voices_runtime, options.voices_model, emitter))
        .flatten();
    let inputs = prepared
        .into_iter()
        .map(|(channel, input, detector)| ChannelInput {
            channel,
            source: build_source(&session, channel, input, clock, options.fast),
            detector: Box::new(detector),
        })
        .collect();
    session.start(inputs, Box::new(recognizer), voices, &control);

    match session.supervise(&controls) {
        Outcome::Completed => Ok(()),
        Outcome::Failed(message) => Err(failure("engine_failed")(message)),
        Outcome::ReaderGone => Err(failure("output_closed")("nobody reads the output".into())),
    }
}

fn report_panics(emitter: Arc<Emitter>) {
    std::panic::set_hook(Box::new(move |info| {
        if voices::contained() {
            let _ = writeln!(std::io::stderr(), "voice: {info}");
            return;
        }
        let place = info
            .location()
            .map(|at| format!("{}:{}", at.file(), at.line()))
            .unwrap_or_default();
        emitter.emit(&Event::Error {
            code: "internal",
            message: format!("unexpected failure at {place}"),
        });
        // Unwinding is only there for the voice thread; elsewhere a panic still ends here.
        std::process::abort();
    }));
}

fn main() -> ExitCode {
    let started = Instant::now();
    let emitter = Arc::new(Emitter::new(Box::new(std::io::stdout())));
    report_panics(emitter.clone());

    let options = match args::parse(std::env::args().skip(1)) {
        Ok(options) => options,
        Err(message) => {
            emitter.emit(&Event::Error {
                code: "usage",
                message,
            });
            return ExitCode::from(EXIT_USAGE);
        }
    };
    match run(options, &emitter, started) {
        Ok(()) => {
            emitter.emit(&Event::Stopped);
            ExitCode::SUCCESS
        }
        Err(Failure { code, message }) => {
            emitter.emit(&Event::Error { code, message });
            ExitCode::from(EXIT_FAILURE)
        }
    }
}
