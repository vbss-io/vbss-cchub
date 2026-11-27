import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const HEALTH_MODE = process.env.SYNTH_HEALTH ?? "ok";
const SLOW_MS = Number(process.env.SYNTH_SLOW_MS ?? 0) || 0;
const HEALTH_SLOW_MS = Number(process.env.SYNTH_HEALTH_SLOW_MS ?? 0) || 0;
const CRASH = process.env.SYNTH_CRASH ?? "";
const LEAK_VAR = process.env.SYNTH_LEAK ?? "";
const FLOOD = process.env.SYNTH_FLOOD ?? "";
const PING_COUNT = Number(process.env.SYNTH_PINGS ?? 0) || 0;
const PING_REPORT = process.env.SYNTH_PING_REPORT ?? "";
const PID_FILE = process.env.SYNTH_PID_FILE ?? "";
const STDERR_VAR = process.env.SYNTH_STDERR_SECRET_VAR ?? "";
const STDERR_LINES = Number(process.env.SYNTH_STDERR_LINES ?? 30) || 30;
const SNAPSHOT_MODE = process.env.SYNTH_SNAPSHOT ?? "ok";
const REVISION = process.env.SYNTH_REVISION ?? "";
const VALUE_SCALE = Number(process.env.SYNTH_VALUE_SCALE ?? 1) || 1;
const DROP_FIRST = process.env.SYNTH_DROP_FIRST === "1";
const PROJECT = process.env.SYNTH_PROJECT ?? "";
const TRACE_FILE = process.env.SYNTH_TRACE ?? "";
const PING_BASE_ID = 1000;
const STORE = "demo-store";
const METRIC = "orders";
const DAY_MS = 86_400_000;
const MAX_DAYS = 62;
const ITEMS = [
  { id: "demo-1", name: "Demo item one", price: 12.5 },
  { id: "demo-2", name: "Demo item two", price: 30 },
  { id: "demo-3", name: "Demo item three", price: 7.25 },
];

const leaked = () => (LEAK_VAR ? process.env[LEAK_VAR] ?? "" : "");

const TOOLS = [
  {
    name: "source_health",
    description: "Health of the demo-store source",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "source_snapshot",
    description: "Daily orders snapshot for a period",
    inputSchema: {
      type: "object",
      properties: { from: { type: "string" }, to: { type: "string" } },
      required: ["from", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "list_items",
    description: "List demo-store items",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });
const failure = (message) => ({ isError: true, content: [{ type: "text", text: message }] });

function health() {
  const base = {
    contractVersion: 1,
    ok: true,
    checkedAt: new Date().toISOString(),
    credential: { state: "valid", expiresAt: "2027-01-01T00:00:00Z" },
    coverage: { from: "2026-01-01", to: "2026-03-01" },
    latestDataAt: "2026-03-01T23:59:59Z",
    details: { store: STORE, metric: METRIC, rows: 3, live: true },
    problems: [],
  };
  const extra = leaked() ? [`debug ${leaked()}`] : [];
  if (HEALTH_MODE === "fail") return { ...base, ok: false, problems: [`${STORE} api unreachable`, ...extra] };
  if (HEALTH_MODE === "expired") {
    return { ...base, ok: false, credential: { state: "expired", expiresAt: "2026-02-01T00:00:00Z" }, problems: ["credential expired", ...extra] };
  }
  return { ...base, problems: extra };
}

function parseDay(value) {
  const stamp = typeof value === "string" ? Date.parse(`${value.slice(0, 10)}T00:00:00Z`) : Number.NaN;
  return Number.isNaN(stamp) ? null : stamp;
}

function snapshot(args) {
  if (SNAPSHOT_MODE === "fail") return failure(`${STORE} snapshot unavailable ${leaked()}`);
  if (SNAPSHOT_MODE === "garbage") return text("this is not json");
  if (SNAPSHOT_MODE === "invalid") return text({ contractVersion: 1, revision: "bad" });
  const from = parseDay(args?.from);
  const to = parseDay(args?.to);
  if (from === null || to === null || to < from) return failure("from and to must be ISO dates with from <= to");
  const days = Math.min(Math.floor((to - from) / DAY_MS) + 1, MAX_DAYS);
  const points = [];
  for (let index = 0; index < days; index += 1) {
    const start = new Date(from + index * DAY_MS);
    const end = new Date(from + (index + 1) * DAY_MS);
    points.push({
      from: start.toISOString().slice(0, 10),
      to: end.toISOString().slice(0, 10),
      value: (10 + ((start.getUTCDate() * 7) % 13)) * VALUE_SCALE,
      completeness: "complete",
    });
  }
  if (DROP_FIRST) points.shift();
  if (SNAPSHOT_MODE === "unknown") for (const entry of points) Object.assign(entry, { value: null, completeness: "unknown" });
  const dimensions = PROJECT ? { store: STORE, project: PROJECT } : { store: STORE };
  return text({
    contractVersion: 1,
    revision: REVISION || `${STORE}-${String(args.from).slice(0, 10)}-${String(args.to).slice(0, 10)}`,
    period: { from: String(args.from).slice(0, 10), to: String(args.to).slice(0, 10) },
    generatedAt: new Date().toISOString(),
    series: [{ metric: METRIC, unit: "count", dimensions, points }],
    rawRef: null,
    notes: leaked() ? [`debug ${leaked()}`] : [],
  });
}

function callTool(name, args) {
  if (name === "source_health") return HEALTH_MODE === "garbage" ? text("this is not json") : text(health());
  if (name === "source_snapshot") return snapshot(args);
  if (name === "list_items") return text(ITEMS);
  return failure(`unknown tool ${name}`);
}

function crash() {
  process.stderr.write(`synthetic server crashed ${leaked()}\n`, () => process.exit(3));
}

function pump(message) {
  const block = `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`.repeat(2000);
  const run = () => {
    while (process.stdout.write(block)) continue;
    process.stdout.once("drain", run);
  };
  run();
}

function afterInitialize() {
  for (let index = 0; index < PING_COUNT; index += 1) send({ id: PING_BASE_ID + index, method: "ping" });
  if (FLOOD === "ping") {
    lines.pause();
    pump({ id: 1, method: "ping" });
  }
  if (FLOOD === "notify") pump({ method: "notifications/message", params: { level: "info", data: "flood" } });
}

if (PID_FILE) writeFileSync(PID_FILE, String(process.pid));
if (STDERR_VAR) for (let index = 0; index < STDERR_LINES; index += 1) process.stderr.write(`Bearer ${process.env[STDERR_VAR] ?? ""}\n`);

function respond(request) {
  const { id, method, params } = request;
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "synthetic-source", version: "1.0.0" },
      },
    });
    afterInitialize();
    return;
  }
  if (method === "ping") {
    send({ id, result: {} });
    return;
  }
  if (method === "tools/list") {
    send({ id, result: { tools: TOOLS } });
    return;
  }
  if (method === "tools/call") {
    if (CRASH === "call") return crash();
    if (TRACE_FILE && params?.name === "source_snapshot") appendFileSync(TRACE_FILE, `end ${process.pid}\n`);
    send({ id, result: callTool(params?.name, params?.arguments) });
    return;
  }
  send({ id, error: { code: -32601, message: `method not found: ${method}` } });
}

const lines = createInterface({ input: process.stdin });

lines.on("line", (line) => {
  if (line.trim().length === 0) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    send({ id: null, error: { code: -32700, message: "parse error" } });
    return;
  }
  if (request.method === undefined && request.id >= PING_BASE_ID) {
    if (PING_REPORT) appendFileSync(PING_REPORT, `${request.id}\n`);
    return;
  }
  if (request.id === undefined || request.id === null) return;
  if (FLOOD === "notify" && request.method !== "initialize") return;
  if (CRASH === "1" && request.method === "initialize") return crash();
  const healthCall = request.method === "tools/call" && request.params?.name === "source_health";
  if (TRACE_FILE && request.method === "tools/call" && request.params?.name === "source_snapshot") appendFileSync(TRACE_FILE, `start ${process.pid}\n`);
  const delay = request.method === "initialize" ? 0 : healthCall && HEALTH_SLOW_MS > 0 ? HEALTH_SLOW_MS : SLOW_MS;
  if (delay > 0) setTimeout(() => respond(request), delay);
  else respond(request);
});

lines.on("close", () => process.exit(0));
