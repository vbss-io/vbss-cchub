import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { after, describe, it } from "node:test";
import { ALLOWED_HOST_SUFFIXES, MEETINGS_CATALOG } from "../src/meetings/catalog.js";
import { downloadVerified, isAllowedUrl, type FetchLike } from "../src/meetings/download.js";
import { AssetManager } from "../src/meetings/installer.js";
import { readZipEntries } from "../src/meetings/zip.js";
import { buildZip, catalogBodies, digest, dllA, dllB, engineZip, fakeCatalog, pause, servingFetch, speechBytes, tempFolder, until } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-assets-");
after(() => tmp.remove());

let counter = 0;
const nextRoot = (): string => join(tmp.path, `r${(counter += 1)}`);

const manager = (root: string, fetch: FetchLike = servingFetch(), idleTimeoutMs = 5000, onChange: () => void = () => undefined): AssetManager =>
  new AssetManager({ root, catalog: fakeCatalog(), fetch, now: Date.now, onChange, idleTimeoutMs });

const stateOf = (assets: AssetManager): string[] => assets.snapshot().map((asset) => asset.state);

const request = (fetch: FetchLike, target: string, body = speechBytes, url = "https://huggingface.co/x/model.bin") => ({
  fetch,
  url,
  target,
  sizeBytes: body.length,
  sha256: digest(body),
  signal: new AbortController().signal,
  idleTimeoutMs: 2000,
  onProgress: () => undefined,
});

const redirect = (location: string): Response => new Response(null, { status: 302, headers: { location } });

describe("the meetings catalog", () => {
  it("only points at https URLs on allowed hosts, with full checksums", () => {
    assert.deepEqual(MEETINGS_CATALOG.map((asset) => asset.id), ["engine", "speech", "vad", "voice-runtime", "voice-model"]);
    assert.deepEqual(MEETINGS_CATALOG.filter((asset) => asset.optional).map((asset) => asset.id), ["voice-runtime", "voice-model"]);
    const runtime = MEETINGS_CATALOG[3];
    assert.deepEqual(runtime?.extract?.map((file) => file.name), ["onnxruntime.dll"]);
    for (const file of runtime?.extract ?? []) assert.match(file.sha256, /^[0-9a-f]{64}$/);
    for (const asset of MEETINGS_CATALOG) {
      assert.equal(isAllowedUrl(new URL(asset.url)), true, asset.url);
      assert.match(asset.sha256, /^[0-9a-f]{64}$/);
      assert.ok(asset.sizeBytes > 0);
    }
    const engine = MEETINGS_CATALOG[0];
    assert.equal(engine?.extract?.length, 13);
    for (const file of engine?.extract ?? []) assert.match(file.sha256, /^[0-9a-f]{64}$/, file.name);
    assert.equal(ALLOWED_HOST_SUFFIXES.length, 4);
  });

  it("matches host suffixes on a dot boundary and refuses anything but plain https", () => {
    const allowed = ["https://github.com/a", "https://release-assets.githubusercontent.com/a", "https://cas-bridge.xethub.hf.co/a"];
    const refused = ["http://github.com/a", "https://evilgithub.com/a", "https://github.com.evil.example/a", "https://user@github.com/a", "https://github.com:8443/a", "file:///etc/passwd"];
    for (const url of allowed) assert.equal(isAllowedUrl(new URL(url)), true, url);
    for (const url of refused) assert.equal(isAllowedUrl(new URL(url)), false, url);
  });
});

describe("verified download", () => {
  it("follows allowed redirects, relative ones included", async () => {
    const target = join(tmp.path, "ok.part");
    const seen: string[] = [];
    await downloadVerified(
      request(async (url, init) => {
        seen.push(url);
        assert.equal(init.redirect, "manual");
        if (seen.length === 1) return redirect("/x/other");
        if (seen.length === 2) return redirect("https://cdn.hf.co/blob");
        return new Response(new Uint8Array(speechBytes));
      }, target),
    );
    assert.deepEqual(seen, ["https://huggingface.co/x/model.bin", "https://huggingface.co/x/other", "https://cdn.hf.co/blob"]);
    assert.deepEqual(readFileSync(target), speechBytes);
  });

  const failures: [string, FetchLike, RegExp][] = [
    ["a redirect to another host", async () => redirect("https://evil.example/model.bin"), /refused to download from https:\/\/evil\.example/],
    ["a redirect to plain http", async () => redirect("http://huggingface.co/model.bin"), /refused to download from http:/],
    ["a redirect without a location", async () => new Response(null, { status: 302 }), /without a location/],
    ["an endless redirect", async () => redirect("https://huggingface.co/again"), /too many redirects/],
    ["an error status", async () => new Response("no", { status: 500 }), /answered 500/],
    ["a hash mismatch", async () => new Response(new Uint8Array(Buffer.alloc(speechBytes.length, 1))), /checksum/],
    ["a short body", async () => new Response(new Uint8Array(speechBytes.subarray(0, 10))), /incomplete/],
    ["a declared size above the expected one", async () => new Response("x", { headers: { "content-length": String(speechBytes.length + 1) } }), /larger than expected/],
    ["a network failure", async () => Promise.reject(new TypeError("fetch failed")), /download failed: fetch failed/],
  ];

  for (const [name, fetch, expected] of failures) {
    it(`fails on ${name} and leaves no file`, async () => {
      const target = join(tmp.path, `fail-${(counter += 1)}.part`);
      await assert.rejects(downloadVerified(request(fetch, target)), expected);
      assert.equal(existsSync(target), false);
    });
  }

  it("names the network cause behind a failed fetch", async () => {
    const cause = async (): Promise<Response> => {
      throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND huggingface.co") });
    };
    const plain = async (): Promise<Response> => Promise.reject("offline");
    await assert.rejects(downloadVerified(request(cause, join(tmp.path, "cause.part"))), /the download failed: fetch failed \(getaddrinfo ENOTFOUND huggingface\.co\)/);
    await assert.rejects(downloadVerified(request(plain, join(tmp.path, "plain.part"))), /the download failed: offline/);
  });

  it("stops reading as soon as the body exceeds the expected size", async () => {
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1000));
      },
      cancel() {
        cancelled = true;
      },
    });
    const target = join(tmp.path, "big.part");
    await assert.rejects(downloadVerified(request(async () => new Response(endless), target)), /larger than expected/);
    assert.equal(cancelled, true);
    assert.ok(pulled <= 5, `pulled ${pulled}`);
    assert.equal(existsSync(target), false);
  });

  it("gives up when no data arrives", async () => {
    const silent = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) });
    const target = join(tmp.path, "stall.part");
    await assert.rejects(downloadVerified({ ...request(async () => new Response(silent), target), idleTimeoutMs: 40 }), /stalled/);
  });
});

describe("zip reader", () => {
  it("returns only the listed entries, stored or deflated, and ignores traversal names", async () => {
    const entries = await readZipEntries(engineZip, ["Release/parakeet.dll", "Release/ggml.dll"]);
    assert.deepEqual([...entries.keys()], ["Release/parakeet.dll", "Release/ggml.dll"]);
    assert.deepEqual(entries.get("Release/parakeet.dll"), dllA);
    assert.deepEqual(entries.get("Release/ggml.dll"), dllB);
  });

  it("rejects missing, duplicated, corrupt and unsupported archives", async () => {
    await assert.rejects(readZipEntries(engineZip, ["Release/absent.dll"]), /does not contain/);
    await assert.rejects(readZipEntries(Buffer.from("short"), ["a"]), /too small/);
    await assert.rejects(readZipEntries(Buffer.alloc(100), ["a"]), /no central directory/);
    await assert.rejects(readZipEntries(buildZip([{ name: "a", data: dllA }, { name: "a", data: dllB }]), ["a"]), /twice/);
    const zip = buildZip([{ name: "a", data: dllA }]);
    const directory = zip.readUInt32LE(zip.length - 22 + 16);
    const tampered = (mutate: (copy: Buffer) => void): Buffer => {
      const copy = Buffer.from(zip);
      mutate(copy);
      return copy;
    };
    await assert.rejects(readZipEntries(tampered((copy) => copy.writeUInt32LE(0, directory)), ["a"]), /corrupt/);
    await assert.rejects(readZipEntries(tampered((copy) => copy.writeUInt32LE(0, 0)), ["a"]), /corrupt header/);
    await assert.rejects(readZipEntries(tampered((copy) => copy.writeUInt32LE(1 << 30, directory + 24)), ["a"]), /too large/);
    await assert.rejects(readZipEntries(tampered((copy) => copy.writeUInt32LE(1 << 20, directory + 20)), ["a"]), /truncated/);
    await assert.rejects(readZipEntries(tampered((copy) => copy.writeUInt16LE(12, directory + 10)), ["a"]), /unsupported compression/);
    await assert.rejects(readZipEntries(tampered((copy) => copy.writeUInt32LE(dllA.length + 1, directory + 24)), ["a"]), /declared size/);
    await assert.rejects(readZipEntries(tampered((copy) => copy.writeUInt32LE(10, directory + 24)), ["a"]));
  });
});

describe("asset manager", () => {
  it("installs every asset, extracting only the listed files", async () => {
    const root = nextRoot();
    let changes = 0;
    const assets = manager(root, servingFetch(), 5000, () => (changes += 1));
    assert.deepEqual(stateOf(assets), ["missing", "missing", "missing"]);
    assert.equal(assets.ready(), false);
    assets.install();
    assets.install();
    assert.deepEqual(stateOf(assets), ["downloading", "downloading", "downloading"]);
    assert.equal(await assets.verifyAll(), false);
    await assets.idle();
    assert.deepEqual(stateOf(assets), ["ready", "ready", "ready"]);
    assert.equal(assets.snapshot()[1]?.receivedBytes, speechBytes.length);
    assert.deepEqual(readdirSync(join(root, "engine", "v1")).sort(), ["ggml.dll", "parakeet.dll"]);
    assert.deepEqual(readdirSync(join(root, "engine")), ["v1"]);
    assert.deepEqual(readdirSync(join(root, "quarantine")), []);
    assert.equal(existsSync(join(tmp.path, "escape.dll")), false);
    assert.equal(existsSync(join(root, "escape.dll")), false);
    assert.ok(changes >= 4);
    assets.install();
    assert.deepEqual(stateOf(assets), ["ready", "ready", "ready"]);
    assert.equal(assets.pathOf("speech"), join(root, "models", "speech.bin"));
    assert.equal(await assets.verifyAll(), true);

    const reopened = manager(root);
    assert.deepEqual(stateOf(reopened), ["verifying", "verifying", "verifying"]);
    await reopened.idle();
    assert.deepEqual(stateOf(reopened), ["ready", "ready", "ready"]);
  });

  it("hashes the model first and the libraries last, each file once per start", async () => {
    const root = nextRoot();
    const first = manager(root);
    first.install();
    await first.idle();
    const hashed: string[] = [];
    let release: () => void = () => undefined;
    let gate: Promise<void> = Promise.resolve();
    const counted = new AssetManager({
      root,
      catalog: fakeCatalog(),
      fetch: servingFetch(),
      now: Date.now,
      onChange: () => undefined,
      hash: async (path) => {
        hashed.push(basename(path));
        await gate;
        return digest(readFileSync(path));
      },
    });
    assert.equal(await counted.verifyAll(), true);
    assert.deepEqual(hashed, ["speech.bin", "vad.bin", "parakeet.dll", "ggml.dll"]);

    hashed.length = 0;
    gate = new Promise<void>((resolve) => (release = resolve));
    const during = counted.verifyAll();
    await until(() => hashed.length === 1, "the first hash");
    counted.snapshot();
    release();
    assert.equal(await during, true);
    assert.deepEqual(hashed, ["speech.bin", "vad.bin", "parakeet.dll", "ggml.dll"]);

    hashed.length = 0;
    gate = new Promise<void>((resolve) => (release = resolve));
    const reopened = new AssetManager({ root, catalog: fakeCatalog(), fetch: servingFetch(), now: Date.now, onChange: () => undefined, hash: async (path) => (hashed.push(basename(path)), await gate, digest(readFileSync(path))) });
    reopened.snapshot();
    const start = reopened.verifyAll();
    await until(() => hashed.length === 1, "the background hash");
    release();
    assert.equal(await start, true);
    assert.deepEqual(hashed, ["speech.bin", "vad.bin", "parakeet.dll", "ggml.dll", "parakeet.dll", "ggml.dll"]);
  });

  it("blocks a tampered, extra or missing file and repairs it on the next install", async () => {
    const root = nextRoot();
    const assets = manager(root);
    assets.install();
    await assets.idle();
    const library = join(root, "engine", "v1", "ggml.dll");
    const planted = join(root, "engine", "v1", "ggml-cpu-planted.dll");
    const model = join(root, "models", "speech.bin");

    writeFileSync(planted, "planted");
    assert.equal(await assets.verifyAll(), false);
    assert.match(assets.snapshot()[0]?.error ?? "", /unexpected file in the engine folder: ggml-cpu-planted\.dll/);
    unlinkSync(planted);

    writeFileSync(library, "tampered");
    assert.equal(await assets.verifyAll(), false);
    assert.match(assets.snapshot()[0]?.error ?? "", /ggml\.dll does not match its checksum/);

    unlinkSync(library);
    assert.equal(await assets.verifyAll(), false);
    assert.match(assets.snapshot()[0]?.error ?? "", /ggml\.dll is missing/);

    writeFileSync(model, Buffer.alloc(speechBytes.length, 7));
    assert.equal(await assets.verifyAll(), false);
    assert.match(assets.snapshot()[1]?.error ?? "", /speech\.bin does not match its checksum/);
    writeFileSync(model, "short");
    assert.equal(await assets.verifyAll(), false);
    assert.match(assets.snapshot()[1]?.error ?? "", /expected size/);

    assets.install();
    await assets.idle();
    assert.equal(await assets.verifyAll(), true);
  });

  it("marks a failed download invalid with its reason and keeps installing the rest", async () => {
    const root = nextRoot();
    const assets = manager(root, servingFetch({ ...catalogBodies, "https://huggingface.co/test/speech.bin": Buffer.alloc(speechBytes.length, 2) }));
    assets.install();
    await assets.idle();
    assert.deepEqual(stateOf(assets), ["ready", "invalid", "ready"]);
    assert.match(assets.snapshot()[1]?.error ?? "", /checksum/);
    assert.equal(existsSync(join(root, "models", "speech.bin")), false);
    assert.deepEqual(readdirSync(join(root, "quarantine")), []);
  });

  it("rejects an archive whose listed file does not match, leaving no engine folder", async () => {
    const root = nextRoot();
    const zip = buildZip([{ name: "Release/parakeet.dll", data: dllA }, { name: "Release/ggml.dll", data: Buffer.from("swapped") }]);
    const assets = new AssetManager({ root, catalog: fakeCatalog(zip), fetch: servingFetch({ ...catalogBodies, "https://github.com/test/engine.zip": zip }), now: Date.now, onChange: () => undefined });
    assets.install();
    await assets.idle();
    assert.match(assets.snapshot()[0]?.error ?? "", /ggml\.dll in the archive does not match/);
    assert.deepEqual(readdirSync(join(root, "engine")), []);
  });

  it("cancels a running download, removing the partial file, and can start again", async () => {
    const root = nextRoot();
    let blocked = true;
    let progressed = false;
    const fetch: FetchLike = async (url) => {
      if (!blocked) return servingFetch()(url);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(5));
          },
          pull() {
            progressed = true;
            return new Promise<void>(() => undefined);
          },
        }),
      );
    };
    const assets = manager(root, fetch);
    await assets.cancel();
    assets.install();
    await until(() => progressed, "the partial download");
    await pause(20);
    await assets.cancel();
    assert.deepEqual(stateOf(assets), ["missing", "missing", "missing"]);
    assert.deepEqual(readdirSync(join(root, "quarantine")), []);
    blocked = false;
    writeFileSync(join(root, "quarantine", "old.part"), "leftover");
    assets.install();
    await assets.idle();
    assert.deepEqual(stateOf(assets), ["ready", "ready", "ready"]);
    assert.deepEqual(readdirSync(join(root, "quarantine")), []);
  });
});
