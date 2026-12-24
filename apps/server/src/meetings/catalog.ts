import type { AssetId } from "./types.js";

export interface CatalogFile {
  name: string;
  sha256: string;
}

export interface CatalogAsset {
  id: AssetId;
  name: string;
  publisher: string;
  license: string;
  version: string;
  url: string;
  sizeBytes: number;
  sha256: string;
  fileName: string;
  extract: readonly CatalogFile[] | null;
  folder?: string;
  archiveFolder?: string;
  optional?: boolean;
}

export const ALLOWED_HOST_SUFFIXES: readonly string[] = ["github.com", "githubusercontent.com", "huggingface.co", "hf.co"];

export const ARCHIVE_FOLDER = "Release/";

const ENGINE_FILES: readonly CatalogFile[] = [
  { name: "parakeet.dll", sha256: "b6eee996231ea539416e252b84504930231d3dcf7a86df5d89e1ed25b3fd4dfa" },
  { name: "whisper.dll", sha256: "9b97c86cc0980bf630c673916b2ab7a3f8f591bc8ed59361210d21d111b61e79" },
  { name: "ggml.dll", sha256: "854b3c776bf7b5dfe12dc64206a81fece241582d49adff87346b934e1f006361" },
  { name: "ggml-base.dll", sha256: "8d39c07aa87336605b9f635a620dca54717a05ee469a0a8360a98548c13f79f0" },
  { name: "ggml-cpu-alderlake.dll", sha256: "ad8f82b0844638d32ae3430164253c2959c6ced3df91dfe537bf4a4659a78192" },
  { name: "ggml-cpu-cannonlake.dll", sha256: "ee77279108cabd969f343d59e1b276cd4865e253fd9a95ff2964a3ffc8deb1e1" },
  { name: "ggml-cpu-cascadelake.dll", sha256: "5fc36128c3fd4bdd9695a15a6fb107f0ddae8dfdfff5ebeb2c164cb86fab6c44" },
  { name: "ggml-cpu-haswell.dll", sha256: "4f73242546d21ac9d969d7f0b65b59425b6735f200a282217e4bcdb1241b7412" },
  { name: "ggml-cpu-icelake.dll", sha256: "0c81fb0c1eb667d16704db6769746452204765948e0acccf5a4ac0c24d48de87" },
  { name: "ggml-cpu-sandybridge.dll", sha256: "7359322839c10611644a5f4905ae2bf94727f0d75199f7952c0156bbc07428a4" },
  { name: "ggml-cpu-skylakex.dll", sha256: "1677c24c9dfc47e78af1a23151c39d7275198bc6195c6d3c6b303ab845527d48" },
  { name: "ggml-cpu-sse42.dll", sha256: "12750ca1f363f89aac65897eec07e263f529fd4935d0ee12922663c7904b95e2" },
  { name: "ggml-cpu-x64.dll", sha256: "c693e520294a5c4c664676d32a5adbd4dd4afc737abd7f722299833d46807ad1" },
];

export const MEETINGS_CATALOG: readonly CatalogAsset[] = [
  {
    id: "engine",
    name: "whisper.cpp engine",
    publisher: "ggml-org/whisper.cpp",
    license: "MIT",
    version: "b5907",
    url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip",
    sizeBytes: 9_168_428,
    sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
    fileName: "whisper-bin-x64.zip",
    extract: ENGINE_FILES,
  },
  {
    id: "speech",
    name: "Parakeet TDT 0.6B v3 speech model",
    publisher: "NVIDIA, converted by ggml-org",
    license: "CC-BY-4.0",
    version: "35156454",
    url: "https://huggingface.co/ggml-org/parakeet-GGUF/resolve/35156454d1a39de06863303dd209fd2bed6ee079/ggml-parakeet-tdt-0.6b-v3-q8_0.bin",
    sizeBytes: 668_757_119,
    sha256: "4d64e9e96c2792186d072fde0034df0ad670cf680a2f53069052ead827fd600e",
    fileName: "ggml-parakeet-tdt-0.6b-v3-q8_0.bin",
    extract: null,
  },
  {
    id: "vad",
    name: "Silero voice activity model",
    publisher: "Silero, converted by ggml-org",
    license: "MIT",
    version: "v6.2.0",
    url: "https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v6.2.0.bin",
    sizeBytes: 885_098,
    sha256: "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
    fileName: "ggml-silero-v6.2.0.bin",
    extract: null,
  },
  {
    id: "voice-runtime",
    name: "ONNX Runtime speech runtime",
    publisher: "Microsoft, microsoft/onnxruntime",
    license: "MIT",
    version: "1.32.0",
    url: "https://github.com/microsoft/onnxruntime/releases/download/v1.32.0/onnxruntime-win-x64-1.32.0.zip",
    sizeBytes: 96_945_131,
    sha256: "aaa1d04fcf86bd31e84b90bc0cbde80e632bd0720dcc5d8ba05c4fe45c09d127",
    fileName: "onnxruntime-win-x64-1.32.0.zip",
    extract: [{ name: "onnxruntime.dll", sha256: "348c3d29d6995eee37e3451825eaddb7ea7400be3afda6ca2286b12bc775f042" }],
    folder: "voice-runtime",
    archiveFolder: "onnxruntime-win-x64-1.32.0/lib/",
    optional: true,
  },
  {
    id: "voice-model",
    name: "CAM++ zh_en voice model",
    publisher: "3D-Speaker (Alibaba), converted by k2-fsa",
    license: "Apache-2.0",
    version: "zh_en 16k common advanced",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
    sizeBytes: 28_281_165,
    sha256: "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b",
    fileName: "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
    extract: null,
    optional: true,
  },
];
