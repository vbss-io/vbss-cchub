import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, describe, it } from "node:test";
import { makeSandbox, sandboxEnv, TEST_AUTOSTART_KEY } from "./helpers.js";

const box = makeSandbox("cch-sandbox-env-");

after(() => rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));

describe("sandboxEnv", () => {
  it("drops every inherited HUB_* variable and never points at the real Run key or share port", () => {
    const leaked = { HUB_APP_EXE: process.execPath, HUB_PARENT_PID: "1", HUB_URL: "http://127.0.0.1:4317", HUB_AUTOSTART_KEY: "HKCU:\\leaked", HUB_SHARE_PORT: "4318" };
    const before = { ...process.env };
    Object.assign(process.env, leaked);
    try {
      const env = sandboxEnv(box, { HUB_PORT: "4999" });
      for (const key of ["HUB_APP_EXE", "HUB_PARENT_PID", "HUB_URL"]) assert.equal(env[key], undefined, key);
      assert.equal(env.HUB_AUTOSTART_KEY, TEST_AUTOSTART_KEY);
      assert.equal(env.HUB_SHARE_PORT, "0");
      assert.equal(env.HUB_PORT, "4999");
      assert.equal(env.HUB_HOME, box.home);
    } finally {
      for (const key of Object.keys(leaked)) delete process.env[key];
      Object.assign(process.env, before);
    }
  });
});
