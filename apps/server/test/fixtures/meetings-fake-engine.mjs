import { appendFileSync, readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const script = JSON.parse(process.env.MEETINGS_FAKE_ENGINE_SCRIPT ? readFileSync(process.env.MEETINGS_FAKE_ENGINE_SCRIPT, "utf8") : "{}");
const log = process.env.MEETINGS_FAKE_ENGINE_LOG;
const record = (entry) => {
  if (log) appendFileSync(log, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
};
const emit = (line) => process.stdout.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const leave = (code) => {
  record({ kind: "exit", code });
  process.stdout.write("", () => process.exit(code));
};

record({ kind: "spawn", argv });

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const command = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    record({ kind: "command", command });
    if (command !== "stop" || script.ignoreStop) continue;
    for (const line of script.onStop ?? []) emit(line);
    emit({ type: "stopped" });
    leave(0);
  }
});
process.stdin.on("end", () => leave(0));

for (const step of script.steps ?? [{ line: { type: "ready", loadMs: 5 } }]) {
  await sleep(step.afterMs ?? 0);
  if (step.stderr) process.stderr.write(step.stderr);
  if (step.line) emit(step.line);
  if (step.exit !== undefined) leave(step.exit);
}
