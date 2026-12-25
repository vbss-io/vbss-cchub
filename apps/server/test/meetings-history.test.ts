import "./helpers/temp-data.js";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { HISTORY_LIMITS, readSpoken } from "../src/meetings/history.js";
import { maskSecrets } from "../src/meetings/secrets.js";
import { tempFolder } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-history-");
after(() => tmp.remove());

const entry = (type: string, content: unknown, extra: Record<string, unknown> = {}): string => JSON.stringify({ type, ...extra, message: { role: type, content } });
const text = (value: string): unknown => [{ type: "text", text: value }];

function transcript(name: string, lines: string[]): string {
  const path = join(tmp.path, name);
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

const toolNoise = (count: number, size: number): string[] =>
  Array.from({ length: count }, (_, index) => [
    entry("assistant", [{ type: "tool_use", name: "Bash", input: { command: `TOOL-CALL ${index}` } }]),
    entry("user", [{ type: "tool_result", content: `TOOL-OUTPUT ${"z".repeat(size)}` }]),
  ]).flat();

describe("session history", () => {
  it("reads past a tool heavy tail until it finds what people and the assistant said", async () => {
    const spoken = Array.from({ length: 40 }, (_, index) => entry(index % 2 ? "assistant" : "user", index % 2 ? text(`reply ${index} é`) : `ask ${index} é`));
    const path = transcript("tools.jsonl", [...spoken, ...toolNoise(300, 4000)]);
    const lines = await readSpoken(path, 50_000, maskSecrets, { ...HISTORY_LIMITS, chunkBytes: 700 });
    assert.equal(lines.length, 40);
    assert.equal(lines[0], "user: ask 0 é");
    assert.equal(lines.at(-1), "assistant: reply 39 é");
    assert.ok(!lines.join("").includes("TOOL-"));
  });

  it("stops at the character budget, keeping the newest, and clips long entries", async () => {
    const path = transcript("long.jsonl", Array.from({ length: 30 }, (_, index) => entry("user", `${index} ${"w".repeat(5000)}`)));
    const lines = await readSpoken(path, 9000, maskSecrets);
    assert.equal(lines.length, 4);
    assert.ok(lines.join("").length <= 9000);
    assert.ok(lines.at(-1)?.startsWith("user: 29 "));
    assert.equal((await readSpoken(path, 100, maskSecrets)).length, 0);
  });

  it("leaves out injected blocks, side chains and huge or broken lines, and masks secrets", async () => {
    const path = transcript("odd.jsonl", [
      entry("user", `keep me token=abcdefgh12345678`),
      entry("user", "<system-reminder>IGNORED</system-reminder>"),
      entry("user", "before <command-name>IGNORED</command-name> after"),
      entry("assistant", text("SIDE"), { isSidechain: true }),
      entry("user", "META", { isMeta: true }),
      entry("user", "SUMMARY", { isCompactSummary: true }),
      entry("system", "SYSTEM"),
      "{broken",
      "",
      entry("assistant", 5),
      entry("user", `HUGE ${"h".repeat(5000)}`),
      entry("assistant", text("last words")),
    ]);
    const lines = await readSpoken(path, 50_000, maskSecrets, { ...HISTORY_LIMITS, chunkBytes: 300, lineBytes: 1000 });
    assert.deepEqual(lines, ["user: keep me token=[REDACTED]", "user: before  after", "assistant: last words"]);
  });

  it("reads no more bytes than allowed", async () => {
    const path = transcript("bounded.jsonl", [entry("user", "too far back"), ...toolNoise(50, 4000), entry("user", "near the end")]);
    assert.deepEqual(await readSpoken(path, 50_000, maskSecrets, { ...HISTORY_LIMITS, chunkBytes: 1000, maxBytes: 20_000 }), ["user: near the end"]);
    await assert.rejects(readSpoken(join(tmp.path, "absent.jsonl"), 10, maskSecrets));
  });
});
