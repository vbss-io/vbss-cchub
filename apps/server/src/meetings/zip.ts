import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const STORED = 0;
const DEFLATED = 8;

const inflate = promisify(inflateRaw);

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

interface Entry {
  method: number;
  packed: number;
  size: number;
  offset: number;
}

function endOfDirectory(archive: Buffer): number {
  const lowest = Math.max(0, archive.length - END_SIZE - MAX_COMMENT);
  for (let at = archive.length - END_SIZE; at >= lowest; at -= 1) {
    if (archive.readUInt32LE(at) === END_SIGNATURE) return at;
  }
  throw new ZipError("the archive has no central directory");
}

function centralEntries(archive: Buffer, wanted: ReadonlySet<string>): Map<string, Entry> {
  const end = endOfDirectory(archive);
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const found = new Map<string, Entry>();
  for (let index = 0; index < count; index += 1) {
    if (at + CENTRAL_SIZE > archive.length || archive.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new ZipError("the archive directory is corrupt");
    const nameLength = archive.readUInt16LE(at + 28);
    const name = archive.toString("utf8", at + CENTRAL_SIZE, at + CENTRAL_SIZE + nameLength);
    if (wanted.has(name)) {
      if (found.has(name)) throw new ZipError(`the archive lists ${name} twice`);
      found.set(name, {
        method: archive.readUInt16LE(at + 10),
        packed: archive.readUInt32LE(at + 20),
        size: archive.readUInt32LE(at + 24),
        offset: archive.readUInt32LE(at + 42),
      });
    }
    at += CENTRAL_SIZE + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return found;
}

async function entryBytes(archive: Buffer, name: string, entry: Entry): Promise<Buffer> {
  if (entry.size > MAX_ENTRY_BYTES) throw new ZipError(`${name} is too large`);
  if (entry.offset + LOCAL_SIZE > archive.length || archive.readUInt32LE(entry.offset) !== LOCAL_SIGNATURE) throw new ZipError(`${name} has a corrupt header`);
  const start = entry.offset + LOCAL_SIZE + archive.readUInt16LE(entry.offset + 26) + archive.readUInt16LE(entry.offset + 28);
  if (start + entry.packed > archive.length) throw new ZipError(`${name} is truncated`);
  const packed = archive.subarray(start, start + entry.packed);
  if (entry.method !== STORED && entry.method !== DEFLATED) throw new ZipError(`${name} uses an unsupported compression`);
  const data = entry.method === STORED ? packed : await inflate(packed, { maxOutputLength: Math.max(entry.size, 1) });
  if (data.length !== entry.size) throw new ZipError(`${name} does not have its declared size`);
  return data;
}

export async function readZipEntries(archive: Buffer, names: readonly string[]): Promise<Map<string, Buffer>> {
  if (archive.length < END_SIZE) throw new ZipError("the archive is too small");
  const entries = centralEntries(archive, new Set(names));
  const out = new Map<string, Buffer>();
  for (const name of names) {
    const entry = entries.get(name);
    if (!entry) throw new ZipError(`the archive does not contain ${name}`);
    out.set(name, await entryBytes(archive, name, entry));
  }
  return out;
}
