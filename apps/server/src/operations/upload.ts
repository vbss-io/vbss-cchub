import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, parse } from "node:path";
import { BadRequestError } from "../delegation-launch.js";
import type { PathSourceConfig, SourceRecord } from "./types.js";

export const UPLOAD_EXTENSIONS: readonly string[] = ["csv", "json", "xlsx", "xls", "ofx", "txt", "md", "pdf"];
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
const MAX_NAME_LENGTH = 200;
const RESERVED_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;
const SHORT_NAME = /~\d/;
const FORBIDDEN_CHARS = /[\u0000-\u001f<>:"/\\|?*]/;

export class UploadRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: "too-large" | "exists" | "not-a-folder" | "not-supported",
    message: string,
  ) {
    super(message);
  }
}

export function parseUploadName(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return reject("fileName is required");
  if (value.length > MAX_NAME_LENGTH) return reject(`fileName must be at most ${MAX_NAME_LENGTH} characters`);
  if (FORBIDDEN_CHARS.test(value)) return reject("fileName must be a plain file name without folders or special characters");
  if (value.includes("..")) return reject("fileName cannot contain ..");
  if (/^\s/.test(value) || /[. ]$/.test(value)) return reject("fileName cannot start with a space or end with a dot or a space");
  if (SHORT_NAME.test(value)) return reject("fileName cannot contain ~ followed by a digit (it looks like a Windows short name)");
  if (RESERVED_NAME.test((value.split(".")[0] ?? "").trim())) return reject("fileName is a reserved name");
  const { name } = parse(value);
  const extension = extname(value).slice(1).toLowerCase();
  if (name === "" || !UPLOAD_EXTENSIONS.includes(extension)) return reject(`fileName must have one of the extensions: ${UPLOAD_EXTENSIONS.join(", ")}`);
  return value;
}

function reject(message: string): never {
  throw new BadRequestError(message);
}

export function decodeUpload(value: unknown): Buffer {
  if (typeof value !== "string" || value.length === 0) return reject("contentBase64 is required");
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  if (Math.floor((value.length * 3) / 4) - padding > UPLOAD_MAX_BYTES) throw new UploadRefused(413, "too-large", `the file is larger than ${UPLOAD_MAX_BYTES / (1024 * 1024)} MB`);
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) return reject("contentBase64 must be valid base64");
  if (bytes.length === 0) return reject("the file is empty");
  if (bytes.length > UPLOAD_MAX_BYTES) throw new UploadRefused(413, "too-large", `the file is larger than ${UPLOAD_MAX_BYTES / (1024 * 1024)} MB`);
  return bytes;
}

export interface UploadResult {
  fileName: string;
  size: number;
  replaced: boolean;
}

export function assertPathSource(source: SourceRecord): PathSourceConfig {
  if (source.config.kind !== "path") throw new UploadRefused(400, "not-supported", "uploads only work on folder sources");
  return source.config;
}

function sourceFolder(source: SourceRecord): string {
  const config = assertPathSource(source);
  let folder: string;
  try {
    folder = realpathSync.native(config.path);
  } catch {
    throw new UploadRefused(409, "not-a-folder", "the source folder does not exist");
  }
  if (!statSync(folder).isDirectory()) throw new UploadRefused(409, "not-a-folder", "the source is a single file; uploads need a folder source");
  return folder;
}

function existingKind(target: string): "none" | "file" | "other" {
  try {
    return lstatSync(target).isFile() ? "file" : "other";
  } catch {
    return "none";
  }
}

function realName(target: string): string | null {
  try {
    return basename(realpathSync.native(target));
  } catch {
    return null;
  }
}

export function writeUpload(source: SourceRecord, fileName: string, bytes: Buffer, replace: boolean): UploadResult {
  const folder = sourceFolder(source);
  const target = join(folder, fileName);
  const existing = existingKind(target);
  if (existing === "other") throw new UploadRefused(409, "exists", "a folder or link with that name already exists");
  if (existing === "file" && !replace) throw new UploadRefused(409, "exists", "a file with that name already exists; send replace to overwrite it");
  if (existing === "file" && realName(target)?.toLowerCase() !== fileName.toLowerCase()) {
    throw new UploadRefused(409, "exists", "the name resolves to an existing file with a different name; use its full name");
  }
  const temp = join(folder, `.upload-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
  return { fileName, size: bytes.length, replaced: existing === "file" };
}
