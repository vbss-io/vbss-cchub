import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { tempFolder } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-context-");
const workspaces = join(tmp.path, "workspaces");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");
process.env.HUB_PORT = "4396";
mkdirSync(workspaces, { recursive: true });

const { assertSessions, resolveWorkspace, sessionHistory } = await import("../src/meetings/context.js");
const { updateSettings } = await import("../src/delegation-store.js");
const { applyHook, db } = await import("../src/db.js");

const workspaceFile = (name: string, folders: string[]): void =>
  writeFileSync(join(workspaces, `${name}.code-workspace`), JSON.stringify({ folders: folders.map((path) => ({ path })) }));

const session = (id: string, cwd: string | null, lines?: { type: string; text: string }[]): void => {
  const transcript = join(tmp.path, `${id}.jsonl`);
  if (lines) writeFileSync(transcript, lines.map((line) => JSON.stringify({ type: line.type, message: { role: line.type, content: [{ type: "text", text: line.text }] }, timestamp: "2026-01-01T00:00:00Z" })).join("\n"));
  applyHook({
    kind: "session_start",
    sessionId: id,
    cwd,
    source: null,
    hostPid: null,
    shellPid: null,
    title: null,
    message: null,
    notificationType: null,
    model: null,
    tokensIn: null,
    tokensOut: null,
    contextTokens: null,
    agentId: null,
    agentType: null,
    client: "terminal",
    claudePid: null,
    transcriptPath: lines ? transcript : null,
    agentMessage: null,
    shareLabel: null,
  });
};

updateSettings({ workspacesRoot: workspaces });
for (const folder of ["named", "only-repo", "lone"]) mkdirSync(join(workspaces, folder), { recursive: true });
workspaceFile("named", ["only-repo"]);
workspaceFile("repos", ["only-repo", "lone", "missing"]);
workspaceFile("empty", ["missing"]);

after(() => {
  db.close();
  tmp.remove();
});

describe("meeting context", () => {
  it("picks the context folder, then the first repository that exists", () => {
    assert.deepEqual(resolveWorkspace("named"), { cwd: join(workspaces, "named"), repos: [join(workspaces, "only-repo")] });
    assert.deepEqual(resolveWorkspace("repos"), { cwd: join(workspaces, "only-repo"), repos: [join(workspaces, "lone")] });
    assert.throws(() => resolveWorkspace("empty"), /has no folder on disk/);
    assert.throws(() => resolveWorkspace("nowhere"), /unknown workspace/);
  });

  it("reads only what people and the assistant said, within the shared budget", async () => {
    const long = "x".repeat(900);
    session("long-one", join(tmp.path, "project-a"), Array.from({ length: 30 }, (_, index) => ({ type: index % 2 ? "assistant" : "user", text: `${index} ${long}` })));
    session("short-one", null, [{ type: "system", text: "SKIP-ME" }, { type: "user", text: "hello" }]);
    session("silent-one", join(tmp.path, "project-b"));
    assert.throws(() => assertSessions(["long-one", "ghost"]), /unknown session: ghost/);
    assertSessions(["long-one", "short-one"]);

    const [first, second, third, ...rest] = await sessionHistory(["long-one", "short-one", "ghost", "silent-one"]);
    assert.equal(rest.length, 0);
    assert.equal(first?.title, "project-a");
    assert.ok((first?.lines.length ?? 0) > 0 && (first?.lines.join("").length ?? 0) <= 12_500);
    assert.match(first?.lines.at(-1) ?? "", /^assistant: 29 /);
    assert.deepEqual([second?.title, second?.lines], ["short-one", ["user: hello"]]);
    assert.ok(!second?.lines.join("").includes("SKIP-ME"));
    assert.deepEqual([third?.title, third?.lines], ["project-b", []]);
    assert.deepEqual(await sessionHistory([]), []);
  });
});
