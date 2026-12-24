use std::path::PathBuf;

const DEFAULT_THREADS: i32 = 6;
const MAX_THREADS: i32 = 64;

#[derive(Debug, Clone, PartialEq)]
pub enum Input {
    Device,
    Wav(PathBuf),
}

#[derive(Debug, PartialEq)]
pub struct RunOptions {
    pub engine_dir: PathBuf,
    pub model: PathBuf,
    pub vad: PathBuf,
    pub voices_runtime: Option<PathBuf>,
    pub voices_model: Option<PathBuf>,
    pub mic: Option<Input>,
    pub system: Option<Input>,
    pub threads: i32,
    pub fast: bool,
}

fn required(value: Option<PathBuf>, flag: &str) -> Result<PathBuf, String> {
    value.ok_or_else(|| format!("{flag} is required"))
}

fn parse_threads(value: &str) -> Result<i32, String> {
    value
        .parse()
        .ok()
        .filter(|threads| (1..=MAX_THREADS).contains(threads))
        .ok_or_else(|| format!("--threads must be between 1 and {MAX_THREADS}"))
}

pub fn parse(args: impl IntoIterator<Item = String>) -> Result<RunOptions, String> {
    let mut args = args.into_iter();
    if args.next().as_deref() != Some("run") {
        return Err("expected the run command".into());
    }

    let (mut engine_dir, mut model, mut vad) = (None, None, None);
    let (mut voices_runtime, mut voices_model) = (None, None);
    let (mut mic, mut system) = (false, false);
    let (mut wav_mic, mut wav_system) = (None, None);
    let mut threads = DEFAULT_THREADS;
    let mut fast = false;

    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--engine-dir" => engine_dir = Some(PathBuf::from(value()?)),
            "--model" => model = Some(PathBuf::from(value()?)),
            "--vad" => vad = Some(PathBuf::from(value()?)),
            "--voices-runtime" => voices_runtime = Some(PathBuf::from(value()?)),
            "--voices-model" => voices_model = Some(PathBuf::from(value()?)),
            "--wav-mic" => wav_mic = Some(PathBuf::from(value()?)),
            "--wav-system" => wav_system = Some(PathBuf::from(value()?)),
            "--threads" => threads = parse_threads(&value()?)?,
            "--mic" => mic = true,
            "--system" => system = true,
            "--fast" => fast = true,
            _ => return Err(format!("unknown option {flag}")),
        }
    }

    let mic = wav_mic.map(Input::Wav).or(mic.then_some(Input::Device));
    let system = wav_system
        .map(Input::Wav)
        .or(system.then_some(Input::Device));
    if mic.is_none() && system.is_none() {
        return Err("choose at least one input: --mic or --system".into());
    }

    Ok(RunOptions {
        engine_dir: required(engine_dir, "--engine-dir")?,
        model: required(model, "--model")?,
        vad: required(vad, "--vad")?,
        voices_runtime,
        voices_model,
        mic,
        system,
        threads,
        fast,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: [&str; 7] = [
        "run",
        "--engine-dir",
        "C:/engine",
        "--model",
        "m.bin",
        "--vad",
        "v.bin",
    ];

    fn parse_with(extra: &[&str]) -> Result<RunOptions, String> {
        parse(BASE.iter().chain(extra).map(|arg| arg.to_string()))
    }

    #[test]
    fn reads_live_inputs_with_default_threads() {
        let options = parse_with(&["--mic", "--system"]).unwrap();
        assert_eq!(options.engine_dir, PathBuf::from("C:/engine"));
        assert_eq!(options.model, PathBuf::from("m.bin"));
        assert_eq!(options.vad, PathBuf::from("v.bin"));
        assert_eq!(options.mic, Some(Input::Device));
        assert_eq!(options.system, Some(Input::Device));
        assert_eq!(options.threads, 6);
        assert!(!options.fast);
    }

    #[test]
    fn wav_input_replaces_the_live_device() {
        let options =
            parse_with(&["--mic", "--wav-mic", "a.wav", "--fast", "--threads", "2"]).unwrap();
        assert_eq!(options.mic, Some(Input::Wav("a.wav".into())));
        assert_eq!(options.system, None);
        assert_eq!(options.threads, 2);
        assert!(options.fast);
    }

    #[test]
    fn voice_files_are_optional() {
        let options = parse_with(&["--system"]).unwrap();
        assert_eq!((options.voices_runtime, options.voices_model), (None, None));
        let options = parse_with(&[
            "--system",
            "--voices-runtime",
            "r.dll",
            "--voices-model",
            "v.onnx",
        ])
        .unwrap();
        assert_eq!(options.voices_runtime, Some("r.dll".into()));
        assert_eq!(options.voices_model, Some("v.onnx".into()));
        assert!(parse_with(&["--system", "--voices-model"]).is_err());
    }

    #[test]
    fn rejects_invalid_command_lines() {
        assert!(parse(["listen".to_string()]).is_err());
        assert!(parse_with(&[]).unwrap_err().contains("at least one input"));
        assert!(parse_with(&["--mic", "--nope"])
            .unwrap_err()
            .contains("--nope"));
        assert!(parse_with(&["--wav-system"])
            .unwrap_err()
            .contains("needs a value"));
        assert!(parse_with(&["--mic", "--threads", "0"]).is_err());
        assert!(parse_with(&["--mic", "--threads", "x"]).is_err());
        let missing = parse(["run", "--mic"].map(String::from)).unwrap_err();
        assert!(missing.contains("--engine-dir"));
    }
}
