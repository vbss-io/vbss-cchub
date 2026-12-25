import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { SourceConfig, SourceRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-upload-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const upload = await import("../src/operations/upload.js");
const sse = await import("../src/sse.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let folder = "";
let folderCount = 0;
const broadcasts: string[] = [];
let web: S1Listening;

before(async () => {
  sse.onBroadcast((event) => broadcasts.push(event));
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json({ limit: "40mb" }));
  app.use("/ops", operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_sources; DELETE FROM ops_settings;`);
  folderCount += 1;
  folder = join(box.tmp, `inbox-${folderCount}`);
  mkdirSync(folder, { recursive: true });
  broadcasts.length = 0;
});

const folderSource = (config: SourceConfig = { kind: "path", path: folder }): SourceRecord =>
  store.createSource({ name: "Inbox", kind: config.kind, projects: [], config, mode: "investigation" });

const b64 = (text: string | Buffer): string => Buffer.from(text).toString("base64");

const send = (id: string, body: unknown) => s1Request(web.base, "POST", `/ops/sources/${id}/upload`, body);

describe("upload names", () => {
  it("accepts plain names with an allowed extension in any case", () => {
    for (const name of ["report.csv", "Q1 report.JSON", "bank.ofx", "notes.txt", "readme.md", "book.xlsx", "old.xls", "scan.pdf", "a.b.csv", "é.csv", "a~b.csv", "CONIN.csv", "COM10.csv"]) {
      assert.equal(upload.parseUploadName(name), name);
    }
  });

  it("rejects separators, traversal, reserved names, trailing dots and spaces and other extensions", () => {
    const bad: unknown[] = [
      undefined,
      null,
      3,
      "",
      "a/b.csv",
      "a\\b.csv",
      "/abs.csv",
      "C:\\x.csv",
      "../x.csv",
      "..\\x.csv",
      "..",
      ".",
      "x..csv",
      "a:b.csv",
      "a:stream.csv",
      "a*.csv",
      "a?.csv",
      'a".csv',
      "a<b.csv",
      "a|b.csv",
      "a\u0000b.csv",
      "a\nb.csv",
      "con.csv",
      "CON.txt",
      "nul.md",
      "Aux.json",
      "com1.csv",
      "LPT9.pdf",
      "CONIN$.txt",
      "conout$.csv",
      "CONOUT$.csv",
      "CONIN$ .txt",
      "COM¹.csv",
      "COM².csv",
      "COM³.csv",
      "LPT¹.txt",
      "LPT².txt",
      "lpt³.md",
      "LONGFI~1.CSV",
      "a~1.csv",
      "report~2.json",
      "con .csv",
      "report.csv.",
      "report.csv ",
      " report.csv",
      "report.exe",
      "report",
      ".csv",
      "report.csv.exe",
      "x".repeat(201) + ".csv",
    ];
    for (const value of bad) assert.throws(() => upload.parseUploadName(value), /fileName/, JSON.stringify(value));
  });
});

describe("upload content", () => {
  it("decodes canonical base64 up to the size limit and refuses the rest", () => {
    assert.equal(upload.decodeUpload(b64("a,b\n1,2\n")).toString("utf8"), "a,b\n1,2\n");
    const exact = Buffer.alloc(upload.UPLOAD_MAX_BYTES, 7);
    assert.equal(upload.decodeUpload(exact.toString("base64")).length, upload.UPLOAD_MAX_BYTES);
    const over = Buffer.alloc(upload.UPLOAD_MAX_BYTES + 1, 7).toString("base64");
    assert.throws(() => upload.decodeUpload(over), (err: unknown) => err instanceof upload.UploadRefused && err.status === 413 && err.code === "too-large");
    for (const value of [undefined, 5, "", "***", "YQ", "YQ=", "Y Q==", "YWJj\nZA=="]) assert.throws(() => upload.decodeUpload(value), /contentBase64/, JSON.stringify(value));
    assert.throws(() => upload.decodeUpload("===="), /contentBase64|empty/);
  });
});

describe("upload route", () => {
  it("writes the file into the folder, leaves no temp file and re-runs the source check", async () => {
    const source = folderSource();
    assert.equal(source.state, "not-configured");
    const res = await send(source.id, { fileName: "sales.csv", contentBase64: b64("date,total\n2026-11-01,10\n") });
    assert.equal(res.status, 201, res.text);
    const body = res.json as { file: { fileName: string; size: number; replaced: boolean }; source: SourceRecord; check: { ok: boolean; checkedAt: number } };
    assert.deepEqual(body.file, { fileName: "sales.csv", size: 25, replaced: false });
    assert.equal(readFileSync(join(folder, "sales.csv"), "utf8"), "date,total\n2026-11-01,10\n");
    assert.deepEqual(readdirSync(folder), ["sales.csv"]);
    assert.equal(body.source.state, "ready");
    assert.equal(body.check.ok, true);
    assert.equal(store.getSource(source.id)?.state, "ready");
    assert.ok((store.getSource(source.id)?.lastCheckAt ?? 0) > 0);
    assert.ok(broadcasts.includes("operations"));
  });

  it("refuses to overwrite unless replace is true and keeps the original on refusal", async () => {
    const source = folderSource();
    await send(source.id, { fileName: "sales.csv", contentBase64: b64("one") });
    const refused = await send(source.id, { fileName: "sales.csv", contentBase64: b64("two") });
    assert.equal(refused.status, 409);
    assert.equal((refused.json as { code: string }).code, "exists");
    assert.equal(readFileSync(join(folder, "sales.csv"), "utf8"), "one");
    const kept = await send(source.id, { fileName: "sales.csv", contentBase64: b64("two"), replace: false });
    assert.equal(kept.status, 409);
    const replaced = await send(source.id, { fileName: "sales.csv", contentBase64: b64("three"), replace: true });
    assert.equal(replaced.status, 201);
    assert.equal((replaced.json as { file: { replaced: boolean } }).file.replaced, true);
    assert.equal(readFileSync(join(folder, "sales.csv"), "utf8"), "three");
    assert.deepEqual(readdirSync(folder), ["sales.csv"]);
    const fresh = await send(source.id, { fileName: "other.csv", contentBase64: b64("x"), replace: true });
    assert.equal((fresh.json as { file: { replaced: boolean } }).file.replaced, false);
  });

  it("refuses to replace a file through its Windows short name", { skip: process.platform !== "win32" }, async () => {
    const source = folderSource();
    const longName = "quarterly-sales-report.csv";
    await send(source.id, { fileName: longName, contentBase64: b64("one") });
    let shortName = "";
    try {
      shortName = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", `(New-Object -ComObject Scripting.FileSystemObject).GetFile('${join(folder, longName)}').ShortName`], { encoding: "utf8", timeout: 20_000 }).trim();
    } catch {
      shortName = "";
    }
    if (!shortName.includes("~")) return;
    const viaRoute = await send(source.id, { fileName: shortName, contentBase64: b64("two"), replace: true });
    assert.equal(viaRoute.status, 400);
    const source2 = store.getSource(source.id) as SourceRecord;
    assert.throws(
      () => upload.writeUpload(source2, shortName, Buffer.from("two"), true),
      (err: unknown) => err instanceof upload.UploadRefused && err.status === 409 && err.code === "exists",
    );
    assert.equal(readFileSync(join(folder, longName), "utf8"), "one");
    assert.deepEqual(readdirSync(folder), [longName]);
  });

  it("accepts a replace whose name differs only in case from the stored file", async () => {
    const source = folderSource();
    await send(source.id, { fileName: "Sales.csv", contentBase64: b64("one") });
    const res = await send(source.id, { fileName: "sales.csv", contentBase64: b64("two"), replace: true });
    assert.equal(res.status, 201, res.text);
    assert.equal(readFileSync(join(folder, "Sales.csv"), "utf8"), process.platform === "linux" ? "one" : "two");
  });

  it("refuses a name that is already a folder, even with replace", async () => {
    const source = folderSource();
    mkdirSync(join(folder, "data.csv"));
    const res = await send(source.id, { fileName: "data.csv", contentBase64: b64("x"), replace: true });
    assert.equal(res.status, 409);
    assert.equal((res.json as { code: string }).code, "exists");
    assert.deepEqual(readdirSync(folder), ["data.csv"]);
  });

  it("rejects bad names and bodies with 400 and writes nothing", async () => {
    const source = folderSource();
    const parent = join(box.tmp, "escaped.csv");
    for (const fileName of ["../escaped.csv", "..\\escaped.csv", "sub/x.csv", "con.csv", "x.csv.", "x.exe", undefined]) {
      const res = await send(source.id, { fileName, contentBase64: b64("x") });
      assert.equal(res.status, 400, `${String(fileName)}: ${res.text}`);
    }
    assert.equal((await send(source.id, { fileName: "x.csv" })).status, 400);
    assert.equal((await send(source.id, { fileName: "x.csv", contentBase64: "***" })).status, 400);
    assert.equal((await send(source.id, { fileName: "x.csv", contentBase64: b64("x"), replace: "yes" })).status, 400);
    assert.equal((await s1Request(web.base, "POST", `/ops/sources/${source.id}/upload`)).status, 400);
    assert.equal(existsSync(parent), false);
    assert.deepEqual(readdirSync(folder), []);
  });

  it("answers 413 for a file above the limit", async () => {
    const source = folderSource();
    const res = await send(source.id, { fileName: "big.csv", contentBase64: Buffer.alloc(upload.UPLOAD_MAX_BYTES + 1, 1).toString("base64") });
    assert.equal(res.status, 413);
    assert.equal((res.json as { code: string }).code, "too-large");
    assert.deepEqual(readdirSync(folder), []);
  });

  it("only works on live folder sources", async () => {
    const mcp = folderSource({ kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null });
    const mcpRes = await send(mcp.id, { fileName: "x.csv", contentBase64: b64("x") });
    assert.equal(mcpRes.status, 400);
    assert.equal((mcpRes.json as { code: string }).code, "not-supported");
    const workspace = folderSource({ kind: "workspace", workspace: "pilot", mcpServers: [] });
    assert.equal((await send(workspace.id, { fileName: "x.csv", contentBase64: b64("x") })).status, 400);
    assert.equal((await send("ghost", { fileName: "x.csv", contentBase64: b64("x") })).status, 404);
    const archived = folderSource();
    store.archiveSource(archived.id);
    assert.equal((await send(archived.id, { fileName: "x.csv", contentBase64: b64("x") })).status, 404);
    assert.deepEqual(readdirSync(folder), []);
  });

  it("refuses a single-file source and a missing folder", async () => {
    const file = join(box.tmp, "single.csv");
    writeFileSync(file, "a\n");
    const single = folderSource({ kind: "path", path: file });
    const singleRes = await send(single.id, { fileName: "x.csv", contentBase64: b64("x") });
    assert.equal(singleRes.status, 409);
    assert.equal((singleRes.json as { code: string }).code, "not-a-folder");
    const missing = folderSource({ kind: "path", path: join(box.tmp, "gone") });
    const missingRes = await send(missing.id, { fileName: "x.csv", contentBase64: b64("x") });
    assert.equal(missingRes.status, 409);
    assert.match((missingRes.json as { error: string }).error, /does not exist/);
    assert.equal(existsSync(join(box.tmp, "x.csv")), false);
  });

  it("is registered only on the operations router behind the feature switch", async () => {
    const source = folderSource();
    delegation.updateSettings({ features: { operations: false } });
    try {
      assert.equal((await send(source.id, { fileName: "x.csv", contentBase64: b64("x") })).status, 404);
    } finally {
      delegation.updateSettings({ features: { operations: true } });
    }
    assert.deepEqual(readdirSync(folder), []);
  });
});
