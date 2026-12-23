import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { runtimeSnapshot } from "../src/runtimes.js";

it("reads process lists whose command lines hold arrows and bullets", { skip: process.platform !== "win32" }, async () => {
  const folder = mkdtempSync(join(tmpdir(), "cch-runtimes-"));
  const bin = join(folder, "claude-probe.exe");
  copyFileSync(process.execPath, bin);
  const child = spawn(bin, ["-e", "setInterval(() => {}, 1000)", "→ • ›"], { windowsHide: true, stdio: "ignore" });
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    const snapshot = await runtimeSnapshot();
    assert.equal(snapshot.error, null);
  } finally {
    const gone = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await gone;
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
