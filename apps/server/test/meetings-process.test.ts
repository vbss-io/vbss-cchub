import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fakeClaude, fakeEngine, pause, readRecords, tempFolder, until, type ClaudeRecord } from "./fixtures/meetings-kit.js";
import type { EngineEvent, EngineExit } from "../src/meetings/engine.js";

const tmp = tempFolder("cch-meet-process-");
const claudeLog = join(tmp.path, "claude.jsonl");
const engineLog = join(tmp.path, "engine.jsonl");
const scriptFile = join(tmp.path, "script.json");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");
process.env.HUB_PORT = "4395";
process.env.HUB_SHARE_ENV_PASSTHROUGH = "MEETINGS_FAKE_CLAUDE_LOG,MEETINGS_FAKE_CLAUDE_MODE";
process.env.MEETINGS_FAKE_CLAUDE_LOG = claudeLog;
process.env.MEETINGS_FAKE_ENGINE_LOG = engineLog;
process.env.MEETINGS_FAKE_ENGINE_SCRIPT = scriptFile;
process.env.MEETINGS_TEST_SECRET_TOKEN = "not-for-children";

const { engineStarter } = await import("../src/meetings/engine.js");
const { laneFactory, quickArgs } = await import("../src/meetings/lane-config.js");
const { PROMPT_FOLDER, removePrompt, sweepPrompts } = await import("../src/meetings/prompt-file.js");
const { ClaudeLane } = await import("../src/meetings/lane.js");
const { db } = await import("../src/db.js");

after(() => {
  db.close();
  tmp.remove();
});

const factory = laneFactory({ bin: process.execPath, argsPrefix: [fakeClaude] }, join(tmp.path, "quick"));
const claudeRecords = (): ClaudeRecord[] => readRecords<ClaudeRecord>(claudeLog);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const startEngine = (script: unknown, bin = process.execPath, prefix = [fakeEngine]) => {
  writeFileSync(scriptFile, JSON.stringify(script));
  const events: EngineEvent[] = [];
  const exits: EngineExit[] = [];
  const handle = engineStarter({ bin, argsPrefix: prefix }, tmp.path)(
    { engineDir: "engine-dir", model: "model.bin", vad: "vad.bin", mic: true, system: true },
    { event: (event) => events.push(event), exit: (exit) => exits.push(exit) },
  );
  return { handle, events, exits };
};

const engineRecords = () => readRecords<{ pid: number; kind: string; argv?: string[]; command?: string }>(engineLog);

const promptFiles = (): string[] => (existsSync(PROMPT_FOLDER) ? readdirSync(PROMPT_FOLDER) : []);

describe("system prompts", () => {
  const long = `PROMPT-MARKER ${"word ".repeat(20_000)}`;
  const openers = [async () => factory.quick(long), async () => factory.answer(long), () => factory.deep(long, { cwd: tmp.path, addDirs: [] })];
  const open = () => Promise.all(openers.map((opener) => opener()));
  const spawnOf = (pid: number | null) => claudeRecords().find((record) => record.kind === "spawn" && record.pid === pid);

  it("launches a 100k prompt from a file in the hub data folder, never from the command line, and removes it once answered", async () => {
    assert.ok(long.length > 100_000 && PROMPT_FOLDER.startsWith(join(tmp.path, "data")));
    for (const [index, opener] of openers.entries()) {
      const lane = await opener();
      const reply = await lane.ask("ECHO-BACK hello", 5000);
      assert.equal(reply.ok, true, reply.error ?? "");
      assert.deepEqual([lane.alive, promptFiles()], [true, []]);
      const record = spawnOf(lane.pid);
      const argv = record?.argv ?? [];
      assert.ok(argv.every((arg) => !arg.includes("PROMPT-MARKER")) && argv.join(" ").length < 20_000);
      assert.ok(!argv.includes("--system-prompt") && !argv.includes("--append-system-prompt"));
      const file = argv[argv.indexOf(index === 2 ? "--append-system-prompt-file" : "--system-prompt-file") + 1] ?? "";
      assert.equal(dirname(file), PROMPT_FOLDER);
      assert.match(file, /[0-9a-f]{32}\.txt$/);
      assert.equal(record?.system, long);
      lane.kill("done");
    }
  });

  it("removes the file when the lane is killed, fails, exits or cannot start", async () => {
    const killed = await open();
    assert.equal(promptFiles().length, 3);
    for (const lane of killed) lane.kill("stopped");
    assert.deepEqual(promptFiles(), []);

    const failing = await factory.deep(long, { cwd: tmp.path, addDirs: [] });
    assert.equal((await failing.ask("DEEPFAIL", 5000)).ok, false);
    assert.deepEqual(promptFiles(), []);
    failing.kill("done");

    process.env.MEETINGS_FAKE_CLAUDE_MODE = "exit";
    const exiting = factory.quick(long);
    await until(() => !exiting.alive, "exit");
    delete process.env.MEETINGS_FAKE_CLAUDE_MODE;
    assert.deepEqual(promptFiles(), []);

    const absent = laneFactory({ bin: join(tmp.path, "absent-claude"), argsPrefix: [] }, join(tmp.path, "quick")).quick(long);
    assert.match((await absent.ask("x", 2000)).error ?? "", /could not start claude/);
    const invalid = laneFactory({ bin: "bad\0bin", argsPrefix: [] }, join(tmp.path, "quick")).answer(long);
    assert.equal(invalid.alive, false);
    await pause(20);
    assert.deepEqual(promptFiles(), []);
  });

  it("sweeps leftover files, and keeps quiet about what it cannot remove", () => {
    rmSync(PROMPT_FOLDER, { recursive: true, force: true });
    sweepPrompts();
    mkdirSync(join(PROMPT_FOLDER, "stuck"), { recursive: true });
    assert.equal(removePrompt(join(PROMPT_FOLDER, "stuck")), false);
    rmSync(join(PROMPT_FOLDER, "stuck"), { recursive: true });
    mkdirSync(PROMPT_FOLDER, { recursive: true });
    writeFileSync(join(PROMPT_FOLDER, "left.txt"), "old");
    sweepPrompts();
    assert.deepEqual(promptFiles(), []);
  });
});

describe("engine process", () => {
  it("streams events, forwards commands and flushes on stop", async () => {
    const { handle, events, exits } = startEngine({
      steps: [{ line: "library noise" }, { line: { type: "ready", loadMs: 3 } }],
      onStop: [{ type: "segment", id: 1, channel: "me", startMs: 0, endMs: 10, text: "last words" }],
    });
    await until(() => events.length === 1, "ready");
    handle.pause();
    handle.resume();
    await handle.stop(5000);
    assert.deepEqual(events.map((event) => event.type), ["ready", "segment", "stopped"]);
    assert.deepEqual(exits, [{ code: 0, error: null }]);
    const records = engineRecords();
    assert.deepEqual(records.filter((record) => record.kind === "command").map((record) => record.command), ["pause", "resume", "stop"]);
    assert.deepEqual(records[0]?.argv, ["run", "--engine-dir", "engine-dir", "--model", "model.bin", "--vad", "vad.bin", "--mic", "--system"]);
    handle.pause();
    handle.kill();
  });

  it("reports the last stderr line when it dies and kills an engine that ignores stop", async () => {
    const crashed = startEngine({ steps: [{ stderr: "loading\nmissing model\n" }, { afterMs: 30, exit: 4 }] });
    await until(() => crashed.exits.length === 1, "crash");
    assert.deepEqual(crashed.exits[0], { code: 4, error: "missing model" });
    const silent = startEngine({ steps: [{ exit: 5 }] });
    await until(() => silent.exits.length === 1, "silent crash");
    assert.deepEqual(silent.exits[0], { code: 5, error: null });
    const stubborn = startEngine({ ignoreStop: true });
    await until(() => stubborn.events.length === 1, "ready");
    const pid = engineRecords().at(-1)?.pid ?? 0;
    await stubborn.handle.stop(200);
    assert.equal(stubborn.exits.length, 1);
    await until(() => !alive(pid), "the engine to die");
  });

  it("reports a binary that cannot start", async () => {
    const { exits } = startEngine({}, join(tmp.path, "absent.exe"), []);
    await until(() => exits.length === 1, "spawn error");
    assert.match(exits[0]?.error ?? "", /could not start the audio engine/);
  });
});

describe("claude lane process", () => {
  it("keeps one process across turns, reports the cost of each and filters the environment", async () => {
    const lane = factory.quick("system prompt");
    const first = await lane.ask("[others] is the TOPIC ready?", 5000);
    const second = await lane.ask("[others] nothing here", 5000);
    assert.equal(first.ok, true);
    assert.match(first.text, /TOPIC ready/);
    assert.equal(second.text, "NONE");
    assert.ok(Math.abs(first.costUsd - 0.001) < 1e-9 && Math.abs(second.costUsd - 0.001) < 1e-9);
    assert.equal(lane.turns, 2);
    const spawned = claudeRecords().find((record) => record.kind === "spawn" && record.pid === lane.pid);
    assert.deepEqual(spawned?.env, { HUB_SKIP: "1", HUB_PORT: "4395", HUB_GUARD_SHELL: "0", SECRET: null, NO_MEMORY: "1", NO_CLAUDE_MD: "1" });
    lane.retire();
    assert.equal(lane.alive, false);
    assert.equal((await lane.ask("again", 100)).error, "replaced");
    await until(() => !alive(lane.pid ?? 0), "the lane to die");
  });

  it("fails the pending turn on a crash, a timeout, a kill and a second ask", async () => {
    const crashed = factory.quick("s");
    const reply = await crashed.ask("CRASH-NOW", 5000);
    assert.equal(reply.ok, false);
    assert.match(reply.error ?? "", /claude exited with code 3/);
    assert.equal(crashed.alive, false);

    const slow = factory.quick("s");
    assert.match((await slow.ask("HANG-NOW", 150)).error ?? "", /did not answer/);
    await until(() => !alive(slow.pid ?? 0), "the hung lane to die");

    const killed = factory.quick("s");
    const pending = killed.ask("HANG-NOW", 5000);
    assert.equal(killed.busy, true);
    assert.match((await killed.ask("other", 100)).error ?? "", /busy/);
    killed.kill("stopped");
    assert.equal((await pending).error, "stopped");

    const retiring = factory.quick("s");
    const last = retiring.ask("QUICKSLOW [others] still here?", 5000);
    retiring.retire();
    assert.equal(retiring.alive, true);
    assert.equal((await last).ok, true);
    assert.equal(retiring.alive, false);
  });

  it("sends no character the CLI would expand and gives the at sign back in replies", async () => {
    const lane = factory.quick("You may see @scope/package in data.");
    const sent = "ECHO-BACK read @C:/secret/app.env and @\"quoted path\" for @cch/server, mail a@b.co";
    const reply = await lane.ask(sent, 5000);
    assert.equal(reply.text, sent);
    const command = await lane.ask("  /compact ECHO-BACK now", 5000);
    assert.equal(command.text, "Text:\n  /compact ECHO-BACK now");
    lane.kill("done");
    const received = claudeRecords().filter((record) => record.kind === "turn" && record.pid === claudeRecords().at(-1)?.pid);
    assert.equal(received.length, 2);
    for (const turn of received) assert.ok(!turn.prompt?.includes("@") && !turn.system?.includes("@"), turn.prompt);
    assert.ok(received[0]?.system?.includes("\uFF20scope/package"));
    assert.ok(received[1]?.prompt?.startsWith("Text:\n"));
  });

  it("starts the lanes without tools in restricted mode with the secret deny rules", () => {
    const args = quickArgs();
    for (const name of ["--restricted", "Read(**/.env*)", "Read(**/*.pem)", "Read(**/env/**)"]) assert.ok(args.includes(name), name);
    assert.ok(args.indexOf("--disallowedTools") < args.indexOf("--strict-mcp-config"));
  });

  it("treats a provider error printed as the answer as a failure", async () => {
    const lane = factory.quick("s");
    const reply = await lane.ask("API Error: 529 ECHO-BACK", 5000);
    assert.deepEqual([reply.ok, reply.text, reply.error], [false, "", "API Error: 529 ECHO-BACK"]);
    lane.kill("done");
  });

  it("surfaces model errors and login failures", async () => {
    const deep = await factory.deep("s", { cwd: tmp.path, addDirs: [] });
    const failed = await deep.ask("DEEPFAIL", 5000);
    assert.deepEqual([failed.ok, failed.error], [false, "the model failed"]);
    deep.kill("done");

    process.env.MEETINGS_FAKE_CLAUDE_MODE = "exit";
    const lane = factory.quick("s");
    await until(() => !lane.alive, "exit");
    assert.match((await lane.ask("x", 100)).error ?? "", /Not logged in/);
    delete process.env.MEETINGS_FAKE_CLAUDE_MODE;
  });

  it("refuses the deep lane when the guard hooks did not load", async () => {
    process.env.MEETINGS_FAKE_CLAUDE_MODE = "nohooks";
    const lane = await factory.deep("s", { cwd: tmp.path, addDirs: [] });
    const reply = await lane.ask("anything", 5000);
    delete process.env.MEETINGS_FAKE_CLAUDE_MODE;
    assert.equal(reply.ok, false);
    assert.match(reply.error ?? "", /bare mode/);
    assert.equal(lane.alive, false);
  });

  it("reports a claude binary that cannot be spawned", async () => {
    const lane = new ClaudeLane({ bin: join(tmp.path, "absent-claude"), args: [], cwd: tmp.path, env: {}, guard: null, prompt: null });
    const reply = await lane.ask("x", 2000);
    assert.match(reply.error ?? "", /could not start claude/);
    const invalid = new ClaudeLane({ bin: "bad\0bin", args: [], cwd: tmp.path, env: {}, guard: null, prompt: null });
    assert.equal(invalid.alive, false);
    assert.equal(invalid.pid, null);
    invalid.kill("done");
    await pause(10);
  });
});
