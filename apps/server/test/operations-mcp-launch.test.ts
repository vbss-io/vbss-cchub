import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, describe, it } from "node:test";
import { fixtures } from "./helpers.js";
import { openMcpClient, parseEnvText, planLaunch } from "../src/operations/mcp-client.js";

interface LaunchPlan {
  file: string;
  args: string[];
  verbatim: boolean;
}

type LaunchRequest = { mode: "command"; envFile: string | null; command: string; args: string[] } | { mode: "workspace"; file: string; server: string };

interface LauncherModule {
  parseEnvText(source: string): Record<string, string>;
  planLaunch(command: string, args: string[], env: Record<string, string>, platform?: NodeJS.Platform): LaunchPlan;
  parseLaunchArgs(argv: string[]): LaunchRequest;
}

const launcherPath = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "ops-mcp-launch.mjs");
const launcher = (await import(pathToFileURL(launcherPath).href)) as LauncherModule;
const SYNTH = join(fixtures, "operations", "synthetic-mcp.mjs");
const isWindows = process.platform === "win32";
const tmp = mkdtempSync(join(tmpdir(), "cch-ops-launch-"));
const child = join(tmp, "child.mjs");
const FILE_SECRET = "launch-file-secret-0123456789";

writeFileSync(
  child,
  `const keys = ["ONE_TOKEN", "REGION", "ALPHA_KEY", "FROM_VAR", "WITH_VAR", "PLAIN_SETTING"];
const env = {};
for (const key of keys) if (process.env[key] !== undefined) env[key] = process.env[key];
process.stdout.write(JSON.stringify({ env, argv: process.argv.slice(2) }));
process.exitCode = Number(process.env.CHILD_EXIT ?? 0);
`,
);

after(() => {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Outcome {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runLauncher(args: string[], env: NodeJS.ProcessEnv = {}): Outcome {
  const result = spawnSync(process.execPath, [launcherPath, ...args], { encoding: "utf8", env: { ...process.env, ...env }, timeout: 20_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const seen = (outcome: Outcome): { env: Record<string, string>; argv: string[] } => JSON.parse(outcome.stdout) as { env: Record<string, string>; argv: string[] };

const workspaceFile = (servers: Record<string, unknown>): string => {
  const file = join(tmp, `ws-${Math.random().toString(36).slice(2)}.mcp.json`);
  writeFileSync(file, JSON.stringify({ mcpServers: servers }));
  return file;
};

describe("launcher parsing", () => {
  it("parses env files exactly like the MCP client", () => {
    const samples = [
      "# c\n\nA=1\nexport B = two \nC='q # x'\nD=\"dq\" # tail\nE=raw # tail\nbad line\n1X=no\nF=\nG='\n",
      "\ufeffKEY=value\r\nOTHER='single quoted'\r\n",
      "export   SPACED=a b c\nx.y-z=dots\n=novalue\n",
    ];
    for (const sample of samples) assert.deepEqual(launcher.parseEnvText(sample), parseEnvText(sample), sample);
  });

  it("plans the same launch as the MCP client, including .cmd shims", () => {
    const env = { ComSpec: "C:\\Windows\\System32\\cmd.exe", PATH: "" };
    const cases: [string, string[], Record<string, string>, NodeJS.Platform][] = [
      ["npx", ["-y", "demo"], {}, "linux"],
      ["C:\\tools\\demo.exe", ["a"], env, "win32"],
      ["C:\\tools\\demo.cmd", ["a b", "c\\"], env, "win32"],
      ["C:\\tools\\demo.bat", [], {}, "win32"],
      ["unknown-cmd", [], env, "win32"],
    ];
    for (const [command, args, vars, platform] of cases) assert.deepEqual(launcher.planLaunch(command, args, vars, platform), planLaunch(command, args, vars, platform), command);
    assert.throws(() => launcher.planLaunch("demo.cmd", ["50%"], {}, "win32"), /cannot be passed through a \.cmd shim/);
    assert.throws(() => launcher.planLaunch("demo.cmd", ["a\nb"], {}, "win32"), /cannot be passed through a \.cmd shim/);
  });

  it("reads the two launch forms and refuses anything else", () => {
    assert.deepEqual(launcher.parseLaunchArgs(["--source-env-file", "x.env", "--", "node", "a.js", "--flag"]), { mode: "command", envFile: "x.env", command: "node", args: ["a.js", "--flag"] });
    assert.deepEqual(launcher.parseLaunchArgs(["--", "node"]), { mode: "command", envFile: null, command: "node", args: [] });
    assert.deepEqual(launcher.parseLaunchArgs(["--workspace-mcp", "w.json", "--server", "alpha"]), { mode: "workspace", file: "w.json", server: "alpha" });
    for (const bad of [[], ["node"], ["--"], ["--source-env-file"], ["--source-env-file", "", "--", "node"], ["--other", "--", "node"], ["--", ""], ["--workspace-mcp", "w.json"], ["--workspace-mcp", "w.json", "--server"], ["--workspace-mcp", "w.json", "--server", "a", "extra"]]) {
      assert.throws(() => launcher.parseLaunchArgs(bad), /ops-mcp-launch|usage/i, JSON.stringify(bad));
    }
  });
});

describe("launching a source command", () => {
  it("merges the env file over the literal env, passes args through and forwards the exit code", () => {
    const envFile = join(tmp, "one.env");
    writeFileSync(envFile, `ONE_TOKEN=${FILE_SECRET}\nREGION=from-file\n`);
    const outcome = runLauncher(["--source-env-file", envFile, "--", process.execPath, child, "a b", "--x=1"], { REGION: "eu", CHILD_EXIT: "7" });
    assert.equal(outcome.status, 7, outcome.stderr);
    assert.deepEqual(seen(outcome), { env: { ONE_TOKEN: FILE_SECRET, REGION: "from-file" }, argv: ["a b", "--x=1"] });
    const plain = runLauncher(["--", process.execPath, child], { REGION: "eu" });
    assert.equal(plain.status, 0, plain.stderr);
    assert.deepEqual(seen(plain).env, { REGION: "eu" });
  });

  it("fails clearly without printing any env value", () => {
    const nul = join(tmp, "nul.env");
    writeFileSync(nul, `ONE_TOKEN=${FILE_SECRET}\0tail\n`);
    const refused = runLauncher(["--source-env-file", nul, "--", process.execPath, child]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /ops-mcp-launch: .*ONE_TOKEN.*NUL/);
    assert.equal(refused.stderr.includes(FILE_SECRET), false);
    assert.equal(refused.stdout, "");
    const missing = runLauncher(["--source-env-file", join(tmp, "absent.env"), "--", process.execPath, child]);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /envFile is not readable/);
    const usage = runLauncher(["node"]);
    assert.notEqual(usage.status, 0);
    assert.match(usage.stderr, /usage/);
    const absent = runLauncher(["--", join(tmp, "no-such-command.exe")]);
    assert.notEqual(absent.status, 0);
    assert.match(absent.stderr, /cannot start/);
  });

  it("serves a real MCP session over inherited stdio", async () => {
    const envFile = join(tmp, "synth.env");
    writeFileSync(envFile, "SYNTH_HEALTH=fail\n");
    const client = await openMcpClient({ command: process.execPath, args: [launcherPath, "--source-env-file", envFile, "--", process.execPath, SYNTH], timeoutMs: 15_000 });
    try {
      assert.deepEqual((await client.listTools()).map((tool) => tool.name), ["source_health", "source_snapshot", "list_items"]);
      assert.match(await client.callTool("source_health"), /api unreachable/);
    } finally {
      await client.close();
    }
  });

  it("runs a .cmd shim with quoted arguments", { skip: !isWindows }, () => {
    const shim = join(tmp, "child-shim.cmd");
    writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${child}" %*\r\n`);
    const outcome = runLauncher(["--", shim, "a b", "c"]);
    assert.equal(outcome.status, 0, outcome.stderr);
    assert.deepEqual(seen(outcome).argv, ["a b", "c"]);
    const unsafe = runLauncher(["--", shim, "50%"]);
    assert.notEqual(unsafe.status, 0);
    assert.match(unsafe.stderr, /cmd shim/);
  });

  it("forwards a termination signal to the server", { skip: isWindows }, async () => {
    const sleeper = join(tmp, "sleeper.mjs");
    const marker = join(tmp, "signal.txt");
    writeFileSync(sleeper, `import { writeFileSync } from "node:fs";\nprocess.on("SIGTERM", () => { writeFileSync(${JSON.stringify(marker)}, "term"); process.exit(0); });\nsetInterval(() => {}, 1000);\nprocess.stdout.write("ready\\n");\n`);
    const proc = spawn(process.execPath, [launcherPath, "--", process.execPath, sleeper], { stdio: ["ignore", "pipe", "pipe"] });
    await new Promise<void>((resolve) => proc.stdout.once("data", () => resolve()));
    const exited = new Promise<number | null>((resolve) => proc.once("exit", (code) => resolve(code)));
    proc.kill("SIGTERM");
    assert.equal(await exited, 0);
  });
});

describe("launching a workspace MCP server", () => {
  it("reads the entry at spawn time and expands variables from the environment", () => {
    const file = workspaceFile({ alpha: { command: process.execPath, args: [child, "${LAUNCH_ARG:-dflt}"], env: { ALPHA_KEY: "ws-secret-value-77", FROM_VAR: "${LAUNCH_UNSET_VAR:-fallback}", WITH_VAR: "pre-${LAUNCH_SET}" } } });
    const outcome = runLauncher(["--workspace-mcp", file, "--server", "alpha"], { LAUNCH_SET: "set-value", CHILD_EXIT: "3" });
    assert.equal(outcome.status, 3, outcome.stderr);
    assert.deepEqual(seen(outcome), { env: { ALPHA_KEY: "ws-secret-value-77", FROM_VAR: "fallback", WITH_VAR: "pre-set-value" }, argv: ["dflt"] });
  });

  it("refuses remote servers, missing entries, broken files and unset variables without printing values", () => {
    const file = workspaceFile({
      web: { type: "http", url: "https://example.invalid/mcp", headers: { Authorization: "Bearer remote-secret-xyz" } },
      sse: { type: "sse", url: "https://example.invalid/sse" },
      bare: { url: "https://example.invalid/mcp" },
      badArgs: { command: "node", args: "a.js" },
      badEnv: { command: "node", env: { A: 1 } },
      unset: { command: process.execPath, args: [child], env: { SECRET_HOLDER: "keep-this-hidden-1234", NEED: "${LAUNCH_NEVER_SET_VAR}" } },
      nul: { command: process.execPath, env: { BAD: "a\u0000b-hidden-value" } },
    });
    for (const [server, message] of [
      ["web", /"web" is a http server; operations runs only start stdio servers/],
      ["sse", /"sse" is a sse server/],
      ["bare", /"bare" is a remote server/],
      ["badArgs", /args must be a list of strings/],
      ["badEnv", /env must map names to strings/],
      ["unset", /LAUNCH_NEVER_SET_VAR is not set/],
      ["nul", /BAD contains a NUL/],
      ["gamma", /has no MCP server "gamma"/],
    ] as const) {
      const outcome = runLauncher(["--workspace-mcp", file, "--server", server]);
      assert.notEqual(outcome.status, 0, server);
      assert.match(outcome.stderr, message, server);
      for (const hidden of ["remote-secret-xyz", "keep-this-hidden-1234", "hidden-value"]) assert.equal(outcome.stderr.includes(hidden), false, server);
    }
    const broken = join(tmp, "broken.mcp.json");
    writeFileSync(broken, "{ not json");
    assert.match(runLauncher(["--workspace-mcp", broken, "--server", "alpha"]).stderr, /could not be parsed/);
    assert.match(runLauncher(["--workspace-mcp", join(tmp, "none.mcp.json"), "--server", "alpha"]).stderr, /could not be read/);
    const shapeless = join(tmp, "shapeless.mcp.json");
    writeFileSync(shapeless, JSON.stringify({ servers: {} }));
    assert.match(runLauncher(["--workspace-mcp", shapeless, "--server", "alpha"]).stderr, /could not be parsed/);
  });
});
