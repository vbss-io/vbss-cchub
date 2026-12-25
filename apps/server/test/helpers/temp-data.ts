import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "cch-temp-data-"));
process.env.HUB_DATA_DIR = dir;

after(async () => {
  (await import("../../src/db.js")).db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});
