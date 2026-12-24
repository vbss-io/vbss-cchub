use crate::segmenter::{SpeechDetector, WINDOW};
use crate::session::{Deadline, Transcriber};
use libloading::os::windows::{
    Library, Symbol, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
};
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::Arc;
use windows::Win32::System::Diagnostics::Debug::{SetErrorMode, SEM_FAILCRITICALERRORS};
use windows::Win32::System::LibraryLoader::{
    SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_SYSTEM32 as SYSTEM_DLLS_ONLY,
};

const CPU_BACKENDS: [&str; 9] = [
    "ggml-cpu-x64.dll",
    "ggml-cpu-sse42.dll",
    "ggml-cpu-sandybridge.dll",
    "ggml-cpu-haswell.dll",
    "ggml-cpu-skylakex.dll",
    "ggml-cpu-cannonlake.dll",
    "ggml-cpu-cascadelake.dll",
    "ggml-cpu-icelake.dll",
    "ggml-cpu-alderlake.dll",
];
const LOG_LEVEL_WARN: c_int = 3;
const LOG_LEVEL_ERROR: c_int = 4;
const SAMPLING_GREEDY: c_int = 0;

type LogCallback = unsafe extern "C" fn(c_int, *const c_char, *mut c_void);
type LogSet = unsafe extern "C" fn(Option<LogCallback>, *mut c_void);
type AbortCallback = unsafe extern "C" fn(*mut c_void) -> bool;

#[repr(C)]
#[derive(Clone, Copy)]
struct ParakeetContextParams {
    use_gpu: bool,
    gpu_device: c_int,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct ParakeetFullParams {
    strategy: c_int,
    n_threads: c_int,
    offset_ms: c_int,
    duration_ms: c_int,
    no_context: bool,
    audio_ctx: c_int,
    new_segment_callback: *mut c_void,
    new_segment_callback_user_data: *mut c_void,
    new_token_callback: *mut c_void,
    new_token_callback_user_data: *mut c_void,
    progress_callback: *mut c_void,
    progress_callback_user_data: *mut c_void,
    encoder_begin_callback: *mut c_void,
    encoder_begin_callback_user_data: *mut c_void,
    abort_callback: Option<AbortCallback>,
    abort_callback_user_data: *mut c_void,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct VadContextParams {
    n_threads: c_int,
    use_gpu: bool,
    gpu_device: c_int,
}

struct ParakeetApi {
    context_params: Symbol<unsafe extern "C" fn() -> *mut ParakeetContextParams>,
    free_context_params: Symbol<unsafe extern "C" fn(*mut ParakeetContextParams)>,
    init: Symbol<unsafe extern "C" fn(*const c_char, ParakeetContextParams) -> *mut c_void>,
    free: Symbol<unsafe extern "C" fn(*mut c_void)>,
    full_params: Symbol<unsafe extern "C" fn(c_int) -> *mut ParakeetFullParams>,
    free_params: Symbol<unsafe extern "C" fn(*mut ParakeetFullParams)>,
    full: Symbol<unsafe extern "C" fn(*mut c_void, ParakeetFullParams, *const f32, c_int) -> c_int>,
    segment_count: Symbol<unsafe extern "C" fn(*mut c_void) -> c_int>,
    segment_text: Symbol<unsafe extern "C" fn(*mut c_void, c_int) -> *const c_char>,
}

struct VadApi {
    context_params: Symbol<unsafe extern "C" fn() -> VadContextParams>,
    init: Symbol<unsafe extern "C" fn(*const c_char, VadContextParams) -> *mut c_void>,
    free: Symbol<unsafe extern "C" fn(*mut c_void)>,
    detect: Symbol<unsafe extern "C" fn(*mut c_void, *const f32, c_int) -> bool>,
    reset: Symbol<unsafe extern "C" fn(*mut c_void)>,
    probability_count: Symbol<unsafe extern "C" fn(*mut c_void) -> c_int>,
    probabilities: Symbol<unsafe extern "C" fn(*mut c_void) -> *mut f32>,
}

pub struct Engine {
    parakeet: Arc<ParakeetApi>,
    vad: Arc<VadApi>,
}

unsafe extern "C" fn log_to_stderr(level: c_int, text: *const c_char, _: *mut c_void) {
    if (level == LOG_LEVEL_WARN || level == LOG_LEVEL_ERROR) && !text.is_null() {
        let text = unsafe { CStr::from_ptr(text) };
        let _ = write!(std::io::stderr(), "{}", text.to_string_lossy());
    }
}

unsafe extern "C" fn deadline_passed(deadline: *mut c_void) -> bool {
    unsafe { &*deadline.cast::<Deadline>() }.passed()
}

fn load(directory: &Path, name: &str) -> Result<Library, String> {
    let path = directory.join(name);
    if !path.is_file() {
        return Err(format!("{name} is missing from the engine folder"));
    }
    let flags = LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32;
    unsafe { Library::load_with_flags(&path, flags) }.map_err(|error| {
        format!("{name} could not be loaded ({error}); the Microsoft Visual C++ Redistributable x64 may be missing")
    })
}

// The engine libraries keep global state and worker threads, so they stay loaded until exit.
pub fn load_forever(directory: &Path, name: &str) -> Result<&'static Library, String> {
    load(directory, name).map(|library| &*Box::leak(Box::new(library)))
}

pub unsafe fn symbol<T>(library: &Library, name: &str) -> Result<Symbol<T>, String> {
    unsafe { library.get(name.as_bytes()) }
        .map_err(|_| format!("{name} is missing from the engine"))
}

fn pick_backend(scores: impl IntoIterator<Item = (&'static str, c_int)>) -> Option<&'static str> {
    scores
        .into_iter()
        .filter(|(_, score)| *score > 0)
        .max_by_key(|(_, score)| *score)
        .map(|(name, _)| name)
}

fn backend_score(directory: &Path, name: &'static str) -> Option<(&'static str, c_int)> {
    let library = load(directory, name).ok()?;
    let score =
        unsafe { symbol::<unsafe extern "C" fn() -> c_int>(&library, "ggml_backend_score") }
            .ok()?;
    Some((name, unsafe { score() }))
}

// ggml's own loader also honours GGML_BACKEND_PATH and searches for GPU plugins, so the
// CPU backend is registered by hand from the verified folder.
fn register_cpu_backend(directory: &Path, ggml: &Library) -> Result<(), String> {
    let scores = CPU_BACKENDS
        .into_iter()
        .filter_map(|name| backend_score(directory, name));
    let name = pick_backend(scores).ok_or("no compatible CPU backend in the engine folder")?;
    let backend = load_forever(directory, name)?;
    unsafe {
        let init = symbol::<unsafe extern "C" fn() -> *mut c_void>(backend, "ggml_backend_init")?;
        let register = symbol::<unsafe extern "C" fn(*mut c_void)>(ggml, "ggml_backend_register")?;
        let registration = init();
        if registration.is_null() {
            return Err(format!("{name} failed to initialize"));
        }
        register(registration);
    }
    Ok(())
}

fn path_argument(path: &Path) -> Result<CString, String> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    if !path.is_file() {
        return Err(format!("{name} was not found"));
    }
    let text = path.to_str().ok_or("the model path is not valid Unicode")?;
    CString::new(text).map_err(|_| "the model path is invalid".to_string())
}

pub fn restrict_library_search() -> Result<(), String> {
    unsafe {
        SetErrorMode(SEM_FAILCRITICALERRORS);
        SetDefaultDllDirectories(SYSTEM_DLLS_ONLY)
    }
    .map_err(|error| error.message())
}

impl Engine {
    pub fn load(directory: &Path) -> Result<Self, String> {
        let directory: PathBuf = std::path::absolute(directory).map_err(|e| e.to_string())?;
        load_forever(&directory, "ggml-base.dll")?;
        let ggml = load_forever(&directory, "ggml.dll")?;
        let whisper = load_forever(&directory, "whisper.dll")?;
        let parakeet = load_forever(&directory, "parakeet.dll")?;
        unsafe {
            symbol::<LogSet>(whisper, "whisper_log_set")?(Some(log_to_stderr), ptr::null_mut());
            symbol::<LogSet>(parakeet, "parakeet_log_set")?(Some(log_to_stderr), ptr::null_mut());
        }
        register_cpu_backend(&directory, ggml)?;
        unsafe {
            Ok(Engine {
                parakeet: Arc::new(ParakeetApi {
                    context_params: symbol(parakeet, "parakeet_context_default_params_by_ref")?,
                    free_context_params: symbol(parakeet, "parakeet_free_context_params")?,
                    init: symbol(parakeet, "parakeet_init_from_file_with_params")?,
                    free: symbol(parakeet, "parakeet_free")?,
                    full_params: symbol(parakeet, "parakeet_full_default_params_by_ref")?,
                    free_params: symbol(parakeet, "parakeet_free_params")?,
                    full: symbol(parakeet, "parakeet_full")?,
                    segment_count: symbol(parakeet, "parakeet_full_n_segments")?,
                    segment_text: symbol(parakeet, "parakeet_full_get_segment_text")?,
                }),
                vad: Arc::new(VadApi {
                    context_params: symbol(whisper, "whisper_vad_default_context_params")?,
                    init: symbol(whisper, "whisper_vad_init_from_file_with_params")?,
                    free: symbol(whisper, "whisper_vad_free")?,
                    detect: symbol(whisper, "whisper_vad_detect_speech_no_reset")?,
                    reset: symbol(whisper, "whisper_vad_reset_state")?,
                    probability_count: symbol(whisper, "whisper_vad_n_probs")?,
                    probabilities: symbol(whisper, "whisper_vad_probs")?,
                }),
            })
        }
    }

    pub fn recognizer(
        &self,
        model: &Path,
        threads: i32,
        deadline: Arc<Deadline>,
    ) -> Result<Recognizer, String> {
        let api = self.parakeet.clone();
        let path = path_argument(model)?;
        unsafe {
            let defaults = (api.context_params)();
            let params = ParakeetContextParams {
                use_gpu: false,
                ..*defaults
            };
            (api.free_context_params)(defaults);

            let defaults = (api.full_params)(SAMPLING_GREEDY);
            let full = ParakeetFullParams {
                n_threads: threads,
                no_context: true,
                abort_callback: Some(deadline_passed),
                abort_callback_user_data: Arc::as_ptr(&deadline).cast_mut().cast(),
                ..*defaults
            };
            (api.free_params)(defaults);

            let context = (api.init)(path.as_ptr(), params);
            if context.is_null() {
                return Err("the speech model could not be loaded".into());
            }
            Ok(Recognizer {
                api,
                context,
                params: full,
                _deadline: deadline,
            })
        }
    }

    pub fn detector(&self, model: &Path) -> Result<Vad, String> {
        let api = self.vad.clone();
        let path = path_argument(model)?;
        unsafe {
            let params = VadContextParams {
                n_threads: 1,
                use_gpu: false,
                ..(api.context_params)()
            };
            let context = (api.init)(path.as_ptr(), params);
            if context.is_null() {
                return Err("the voice detection model could not be loaded".into());
            }
            let mut vad = Vad { api, context };
            vad.reset();
            Ok(vad)
        }
    }
}

pub struct Recognizer {
    api: Arc<ParakeetApi>,
    context: *mut c_void,
    params: ParakeetFullParams,
    _deadline: Arc<Deadline>,
}

// The context is owned exclusively and only ever used by the thread that holds the value.
unsafe impl Send for Recognizer {}

impl Transcriber for Recognizer {
    fn transcribe(&mut self, audio: &[f32]) -> Result<String, String> {
        let length = c_int::try_from(audio.len()).map_err(|e| e.to_string())?;
        unsafe {
            let code = (self.api.full)(self.context, self.params, audio.as_ptr(), length);
            if code != 0 {
                return Err(format!("speech engine code {code}"));
            }
            Ok((0..(self.api.segment_count)(self.context))
                .map(|index| (self.api.segment_text)(self.context, index))
                .filter(|text| !text.is_null())
                .map(|text| CStr::from_ptr(text).to_string_lossy().into_owned())
                .collect())
        }
    }
}

impl Drop for Recognizer {
    fn drop(&mut self) {
        unsafe { (self.api.free)(self.context) }
    }
}

pub struct Vad {
    api: Arc<VadApi>,
    context: *mut c_void,
}

// Same exclusive ownership as Recognizer.
unsafe impl Send for Vad {}

impl SpeechDetector for Vad {
    fn probability(&mut self, window: &[f32]) -> Result<f32, String> {
        debug_assert_eq!(window.len(), WINDOW);
        unsafe {
            let detected = (self.api.detect)(self.context, window.as_ptr(), window.len() as c_int);
            let probabilities = (self.api.probabilities)(self.context);
            if !detected
                || probabilities.is_null()
                || (self.api.probability_count)(self.context) != 1
            {
                return Err("voice detection failed".into());
            }
            Ok(*probabilities)
        }
    }

    fn reset(&mut self) {
        unsafe { (self.api.reset)(self.context) }
    }
}

impl Drop for Vad {
    fn drop(&mut self) {
        unsafe { (self.api.free)(self.context) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{align_of, offset_of, size_of};
    use std::time::Duration;

    #[test]
    fn struct_layouts_match_the_b5907_headers() {
        assert_eq!(size_of::<ParakeetContextParams>(), 8);
        assert_eq!(offset_of!(ParakeetContextParams, gpu_device), 4);

        assert_eq!(size_of::<ParakeetFullParams>(), 104);
        assert_eq!(align_of::<ParakeetFullParams>(), 8);
        assert_eq!(offset_of!(ParakeetFullParams, n_threads), 4);
        assert_eq!(offset_of!(ParakeetFullParams, duration_ms), 12);
        assert_eq!(offset_of!(ParakeetFullParams, no_context), 16);
        assert_eq!(offset_of!(ParakeetFullParams, audio_ctx), 20);
        assert_eq!(offset_of!(ParakeetFullParams, new_segment_callback), 24);
        assert_eq!(offset_of!(ParakeetFullParams, new_token_callback), 40);
        assert_eq!(offset_of!(ParakeetFullParams, progress_callback), 56);
        assert_eq!(offset_of!(ParakeetFullParams, encoder_begin_callback), 72);
        assert_eq!(offset_of!(ParakeetFullParams, abort_callback), 88);
        assert_eq!(offset_of!(ParakeetFullParams, abort_callback_user_data), 96);

        assert_eq!(size_of::<VadContextParams>(), 12);
        assert_eq!(offset_of!(VadContextParams, use_gpu), 4);
        assert_eq!(offset_of!(VadContextParams, gpu_device), 8);
    }

    #[test]
    fn picks_the_best_supported_backend() {
        assert_eq!(pick_backend([("a", 0), ("b", 7), ("c", 3)]), Some("b"));
        assert_eq!(pick_backend([("a", 0)]), None);
    }

    #[test]
    fn reports_missing_files_by_name_only() {
        let missing = Path::new("C:/nowhere/engine");
        assert_eq!(
            Engine::load(missing).err().unwrap(),
            "ggml-base.dll is missing from the engine folder"
        );
        assert_eq!(
            path_argument(&missing.join("model.bin")).unwrap_err(),
            "model.bin was not found"
        );
    }

    #[test]
    fn the_abort_callback_follows_the_deadline() {
        let deadline = Deadline::default();
        let pointer = ptr::from_ref(&deadline).cast_mut().cast();
        assert!(!unsafe { deadline_passed(pointer) });
        deadline.start(Duration::ZERO);
        assert!(unsafe { deadline_passed(pointer) });
    }
}
