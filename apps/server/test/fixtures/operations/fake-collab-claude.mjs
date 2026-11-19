import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const flag = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? null) : null;
};
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const prompt = Buffer.concat(chunks).toString("utf8");
const mcpPath = flag("--mcp-config");
const mcp = mcpPath ? JSON.parse(readFileSync(mcpPath, "utf8")) : { mcpServers: {} };
const hub = mcp.mcpServers["ops-hub"];
const name = /^# Operations agent: (.+)$/m.exec(prompt)?.[1] ?? "unknown";
const session = flag("--session-id") ?? "fake-session";
const directive = (key) => new RegExp(`^${key}=(.*)$`, "m").exec(prompt)?.[1]?.trim() ?? null;
const answering = prompt.includes("## Answers to your requests");
const requested = prompt.includes("## Request from another agent");
const mode = answering ? "answers" : requested ? "request" : "plain";

function connect(entry) {
  const child = spawn(entry.command, entry.args ?? [], { env: { ...process.env, ...(entry.env ?? {}) }, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  let buffer = "";
  let next = 1;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = next;
      next += 1;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  return {
    init: () => request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } }),
    call: async (tool, args) => {
      const answer = await request("tools/call", { name: tool, arguments: args });
      return `${tool}: ${answer.result?.isError ? "ERROR " : ""}${answer.result?.content?.[0]?.text ?? JSON.stringify(answer.error)}`;
    },
    close: () => child.stdin.end(),
  };
}

emit({ type: "system", subtype: "hook_started", hook_event: "SessionStart", session_id: session });
emit({ type: "system", subtype: "init", session_id: session, model: "fake", mcp_servers: Object.keys(mcp.mcpServers).map((server) => ({ name: server, status: "connected" })) });

const calls = [];
if (hub && !answering) {
  const client = connect(hub);
  await client.init();
  const ask = directive("FAKE_ASK");
  if (ask) for (const target of ask.split(",")) calls.push(await client.call("ops_ask", { agentId: target.trim(), question: `${name} asks ${target.trim()}` }));
  const open = directive("FAKE_OPEN");
  if (open) calls.push(await client.call("ops_open_investigation", { question: `${name} investigates`, agents: open.split(",").map((item) => item.trim()) }));
  client.close();
}
const pause = Number(directive("FAKE_SLEEP") ?? 0);
if (pause > 0) await sleep(pause);
const gate = directive("FAKE_WAIT");
if (gate) {
  const deadline = Date.now() + 60_000;
  while (!existsSync(gate) && Date.now() < deadline) await sleep(20);
}

const answers = answering ? (prompt.match(/<answer [^>]*>/g) ?? []).join(" ") : "";
const body = [`# ${name} ${mode}`, "", `token seen ${hub?.env?.OPS_RUN_TOKEN ?? "none"}`, ...calls, answers ? `answers ${answers}` : ""].join("\n");
const payload = { title: `${name} ${mode}`, period: { from: null, to: null }, summary: `${name} summary`, facts: [], gaps: [], hypotheses: [], recommendations: [], decisions: [], sourcesUsed: [] };
const fence = "`".repeat(3);
const text = `${body}\n\n${fence}ops-report\n${JSON.stringify(payload)}\n${fence}\n`;
const tokens = Number(directive("FAKE_TOKENS") ?? 0);
const usage = tokens > 0 ? { usage: { input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } : {};
emit({ type: "assistant", session_id: session, message: { id: "final", model: "fake", content: [{ type: "text", text }] } });
emit({ type: "result", subtype: "success", is_error: false, session_id: session, result: text, permission_denials: [], ...usage });
