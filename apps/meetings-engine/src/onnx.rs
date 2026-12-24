use crate::fbank::{Fbank, BINS};
use crate::native;
use crate::voices::Embed;
use libloading::os::windows::Library;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::io::Write;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr;

const API_VERSION: u32 = 32;
const RUNTIME_SERIES: &str = "1.32.";
const DIMENSIONS: usize = 192;
const INPUT_NAME: &CStr = c"x";
const OUTPUT_NAME: &CStr = c"embedding";
const LOG_ERRORS_ONLY: c_int = 3;
const ARENA_ALLOCATOR: c_int = 1;
const DEFAULT_MEMORY: c_int = 0;
const FLOAT_TENSOR: c_int = 1;

// Positions in `struct OrtApi` of onnxruntime_c_api.h 1.32.0; the table only ever grows.
mod position {
    pub const GET_ERROR_MESSAGE: usize = 2;
    pub const CREATE_ENV: usize = 3;
    pub const DISABLE_TELEMETRY_EVENTS: usize = 6;
    pub const CREATE_SESSION: usize = 7;
    pub const RUN: usize = 9;
    pub const CREATE_SESSION_OPTIONS: usize = 10;
    pub const SET_INTRA_OP_NUM_THREADS: usize = 24;
    pub const SET_INTER_OP_NUM_THREADS: usize = 25;
    pub const CREATE_TENSOR_WITH_DATA_AS_ORT_VALUE: usize = 49;
    pub const GET_TENSOR_MUTABLE_DATA: usize = 51;
    pub const GET_TENSOR_ELEMENT_TYPE: usize = 60;
    pub const GET_TENSOR_SHAPE_ELEMENT_COUNT: usize = 64;
    pub const GET_TENSOR_TYPE_AND_SHAPE: usize = 65;
    pub const CREATE_CPU_MEMORY_INFO: usize = 69;
    pub const RELEASE_STATUS: usize = 93;
    pub const RELEASE_VALUE: usize = 96;
    pub const RELEASE_TENSOR_TYPE_AND_SHAPE_INFO: usize = 99;
}

type Handle = *mut c_void;
type Status = *mut c_void;

#[repr(C)]
struct ApiBase {
    get_api: unsafe extern "system" fn(u32) -> *const *const c_void,
    version: unsafe extern "system" fn() -> *const c_char,
}

struct Api {
    error_message: unsafe extern "system" fn(Status) -> *const c_char,
    create_env: unsafe extern "system" fn(c_int, *const c_char, *mut Handle) -> Status,
    disable_telemetry: unsafe extern "system" fn(Handle) -> Status,
    create_session: unsafe extern "system" fn(Handle, *const u16, Handle, *mut Handle) -> Status,
    run: unsafe extern "system" fn(
        Handle,
        Handle,
        *const *const c_char,
        *const Handle,
        usize,
        *const *const c_char,
        usize,
        *mut Handle,
    ) -> Status,
    create_options: unsafe extern "system" fn(*mut Handle) -> Status,
    set_intra_threads: unsafe extern "system" fn(Handle, c_int) -> Status,
    set_inter_threads: unsafe extern "system" fn(Handle, c_int) -> Status,
    create_tensor: unsafe extern "system" fn(
        Handle,
        *mut c_void,
        usize,
        *const i64,
        usize,
        c_int,
        *mut Handle,
    ) -> Status,
    tensor_data: unsafe extern "system" fn(Handle, *mut *mut c_void) -> Status,
    element_type: unsafe extern "system" fn(Handle, *mut c_int) -> Status,
    element_count: unsafe extern "system" fn(Handle, *mut usize) -> Status,
    tensor_info: unsafe extern "system" fn(Handle, *mut Handle) -> Status,
    create_memory_info: unsafe extern "system" fn(c_int, c_int, *mut Handle) -> Status,
    release_status: unsafe extern "system" fn(Status),
    release_value: unsafe extern "system" fn(Handle),
    release_tensor_info: unsafe extern "system" fn(Handle),
}

unsafe fn entry<T: Copy>(table: *const *const c_void, position: usize) -> T {
    debug_assert_eq!(size_of::<T>(), size_of::<*const c_void>());
    unsafe { std::mem::transmute_copy(&*table.add(position)) }
}

impl Api {
    unsafe fn read(table: *const *const c_void) -> Self {
        use position::*;
        unsafe {
            Api {
                error_message: entry(table, GET_ERROR_MESSAGE),
                create_env: entry(table, CREATE_ENV),
                disable_telemetry: entry(table, DISABLE_TELEMETRY_EVENTS),
                create_session: entry(table, CREATE_SESSION),
                run: entry(table, RUN),
                create_options: entry(table, CREATE_SESSION_OPTIONS),
                set_intra_threads: entry(table, SET_INTRA_OP_NUM_THREADS),
                set_inter_threads: entry(table, SET_INTER_OP_NUM_THREADS),
                create_tensor: entry(table, CREATE_TENSOR_WITH_DATA_AS_ORT_VALUE),
                tensor_data: entry(table, GET_TENSOR_MUTABLE_DATA),
                element_type: entry(table, GET_TENSOR_ELEMENT_TYPE),
                element_count: entry(table, GET_TENSOR_SHAPE_ELEMENT_COUNT),
                tensor_info: entry(table, GET_TENSOR_TYPE_AND_SHAPE),
                create_memory_info: entry(table, CREATE_CPU_MEMORY_INFO),
                release_status: entry(table, RELEASE_STATUS),
                release_value: entry(table, RELEASE_VALUE),
                release_tensor_info: entry(table, RELEASE_TENSOR_TYPE_AND_SHAPE_INFO),
            }
        }
    }

    fn check(&self, status: Status) -> Result<(), String> {
        if status.is_null() {
            return Ok(());
        }
        unsafe {
            let message = CStr::from_ptr((self.error_message)(status))
                .to_string_lossy()
                .into_owned();
            (self.release_status)(status);
            Err(message)
        }
    }
}

struct Value<'a> {
    api: &'a Api,
    handle: Handle,
}

impl Drop for Value<'_> {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { (self.api.release_value)(self.handle) }
        }
    }
}

// The environment, session and memory description live as long as the process.
pub struct OnnxEmbedder {
    api: Api,
    session: Handle,
    memory: Handle,
    fbank: Fbank,
}

impl OnnxEmbedder {
    pub fn load(runtime: &Path, model: &Path) -> Result<Self, String> {
        let runtime = std::path::absolute(runtime).map_err(|e| e.to_string())?;
        let (Some(directory), Some(name)) = (
            runtime.parent(),
            runtime.file_name().and_then(|name| name.to_str()),
        ) else {
            return Err("the voice runtime path is invalid".into());
        };
        if !model.is_file() {
            return Err("the voice model was not found".into());
        }
        if !runtime.is_file() {
            return Err("the voice runtime was not found".into());
        }
        let library: &Library = native::load_forever(directory, name)?;
        let model: Vec<u16> = model.as_os_str().encode_wide().chain([0]).collect();
        unsafe {
            let base = native::symbol::<unsafe extern "system" fn() -> *const ApiBase>(
                library,
                "OrtGetApiBase",
            )?();
            if base.is_null() {
                return Err("the voice runtime has no interface".into());
            }
            let version = CStr::from_ptr(((*base).version)()).to_string_lossy();
            if !version.starts_with(RUNTIME_SERIES) {
                return Err(format!("unsupported voice runtime version {version}"));
            }
            let table = ((*base).get_api)(API_VERSION);
            if table.is_null() {
                return Err("the voice runtime interface is not available".into());
            }
            OnnxEmbedder::open(Api::read(table), &model).map_err(|detail| {
                // The runtime's own message holds full paths, so it stays out of the events.
                let _ = writeln!(std::io::stderr(), "voice: {detail}");
                "the voice model could not be loaded".into()
            })
        }
    }

    unsafe fn open(api: Api, model: &[u16]) -> Result<Self, String> {
        unsafe {
            let mut env = ptr::null_mut();
            api.check((api.create_env)(
                LOG_ERRORS_ONLY,
                c"meetings".as_ptr(),
                &mut env,
            ))?;
            api.check((api.disable_telemetry)(env))?;
            let mut options = ptr::null_mut();
            api.check((api.create_options)(&mut options))?;
            api.check((api.set_intra_threads)(options, 1))?;
            api.check((api.set_inter_threads)(options, 1))?;
            let mut session = ptr::null_mut();
            api.check((api.create_session)(
                env,
                model.as_ptr(),
                options,
                &mut session,
            ))?;
            let mut memory = ptr::null_mut();
            api.check((api.create_memory_info)(
                ARENA_ALLOCATOR,
                DEFAULT_MEMORY,
                &mut memory,
            ))?;
            Ok(OnnxEmbedder {
                api,
                session,
                memory,
                fbank: Fbank::new(),
            })
        }
    }

    fn run(&self, features: &mut [f32]) -> Result<Vec<f32>, String> {
        let api = &self.api;
        let shape = [1, (features.len() / BINS) as i64, BINS as i64];
        let mut input = Value {
            api,
            handle: ptr::null_mut(),
        };
        let mut output = Value {
            api,
            handle: ptr::null_mut(),
        };
        unsafe {
            api.check((api.create_tensor)(
                self.memory,
                features.as_mut_ptr().cast(),
                size_of_val(features),
                shape.as_ptr(),
                shape.len(),
                FLOAT_TENSOR,
                &mut input.handle,
            ))?;
            api.check((api.run)(
                self.session,
                ptr::null_mut(),
                [INPUT_NAME.as_ptr()].as_ptr(),
                [input.handle].as_ptr(),
                1,
                [OUTPUT_NAME.as_ptr()].as_ptr(),
                1,
                &mut output.handle,
            ))?;
            let mut info = ptr::null_mut();
            api.check((api.tensor_info)(output.handle, &mut info))?;
            let (mut kind, mut count) = (0, 0);
            let described = api
                .check((api.element_type)(info, &mut kind))
                .and_then(|()| api.check((api.element_count)(info, &mut count)));
            (api.release_tensor_info)(info);
            described?;
            if kind != FLOAT_TENSOR || count != DIMENSIONS {
                return Err("the voice model has an unexpected output".into());
            }
            let mut data = ptr::null_mut();
            api.check((api.tensor_data)(output.handle, &mut data))?;
            Ok(std::slice::from_raw_parts(data.cast::<f32>(), count).to_vec())
        }
    }
}

fn normalise(mut vector: Vec<f32>) -> Result<Vec<f32>, String> {
    let norm = vector.iter().map(|v| v * v).sum::<f32>().sqrt();
    if !norm.is_finite() || norm <= 0.0 {
        return Err("the voice model returned no usable values".into());
    }
    vector.iter_mut().for_each(|v| *v /= norm);
    Ok(vector)
}

impl Embed for OnnxEmbedder {
    fn embed(&mut self, audio: &[f32]) -> Result<Vec<f32>, String> {
        let mut features = self.fbank.features(audio);
        if features.is_empty() {
            return Err("the speech is too short".into());
        }
        normalise(self.run(&mut features)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn a_missing_model_or_runtime_is_an_error() {
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let missing = Path::new("C:/nowhere/onnxruntime.dll");
        let error =
            |runtime: &Path, model: &Path| OnnxEmbedder::load(runtime, model).err().unwrap();
        assert!(error(missing, Path::new("C:/nowhere/m.onnx")).contains("model was not found"));
        assert!(error(missing, &manifest).contains("runtime was not found"));
        assert!(error(&manifest, &manifest).contains("could not be loaded"));
    }

    #[test]
    fn a_library_that_is_not_the_runtime_is_refused() {
        let system = std::env::var("SystemRoot").unwrap();
        let other = PathBuf::from(system).join("System32/version.dll");
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let error = OnnxEmbedder::load(&other, &manifest).err().unwrap();
        assert!(error.contains("OrtGetApiBase"), "{error}");
    }

    #[test]
    fn embeddings_are_unit_vectors_or_nothing() {
        assert_eq!(normalise(vec![3.0, 4.0]).unwrap(), [0.6, 0.8]);
        assert!(normalise(vec![0.0, 0.0]).is_err());
        assert!(normalise(vec![f32::NAN, 1.0]).is_err());
    }
}
