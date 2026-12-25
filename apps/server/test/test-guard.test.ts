import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { refuseRealDataInTests } from "../src/test-guard.js";

const serverDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const home = mkdtempSync(join(tmpdir(), "cch-test-guard-"));
after(() => rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));

const real = join(home, ".vbss-cchub");
const other = join(home, "sandbox");
const refused = /tried to open the user's database/;

function openDatabase(extra: Record<string, string>): { status: number | null; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, USERPROFILE: home, HOME: home };
  for (const key of ["HUB_DATA_DIR", "HUB_HOME", "NODE_TEST_CONTEXT"]) delete env[key];
  const args = ["--import", "tsx", "--input-type=module", "-e", 'await import("./src/db.ts")'];
  const { status, stderr } = spawnSync(process.execPath, args, { cwd: serverDir, env: { ...env, ...extra }, encoding: "utf8", timeout: 60_000 });
  return { status, stderr };
}

describe("tests never open the user's database", () => {
  it("refuses the default folder, and the real folder even when it is set on purpose", () => {
    const test = { NODE_TEST_CONTEXT: "child-v8" };
    assert.throws(() => refuseRealDataInTests(real, test, "", home), refused);
    assert.throws(() => refuseRealDataInTests(other, test, "", home), refused);
    assert.throws(() => refuseRealDataInTests(real, { ...test, HUB_DATA_DIR: real }, "", home), refused);
    assert.throws(() => refuseRealDataInTests(real, {}, "C:/repo/test/daily.test.ts", home), refused);
  });

  it("accepts a sandbox, and the default folder outside tests", () => {
    assert.doesNotThrow(() => refuseRealDataInTests(other, { NODE_TEST_CONTEXT: "child-v8", HUB_DATA_DIR: other }, "", home));
    assert.doesNotThrow(() => refuseRealDataInTests(other, { NODE_TEST_CONTEXT: "child-v8", HUB_HOME: home }, "", home));
    assert.doesNotThrow(() => refuseRealDataInTests(real, {}, "C:/app/server.js", home));
  });

  it("stops the database module before it creates anything, only under a test", () => {
    const blocked = openDatabase({ NODE_TEST_CONTEXT: "child-v8" });
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, refused);
    assert.equal(existsSync(real), false);
    assert.equal(openDatabase({}).status, 0);
    assert.equal(existsSync(join(real, "hub.db")), true);
  });
});
