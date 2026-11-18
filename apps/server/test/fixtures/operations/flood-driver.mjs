import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [modulePath, synthPath, mode, pidFile, timeoutMs] = process.argv.slice(2);
const { openMcpClient } = await import(pathToFileURL(modulePath).href);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const started = Date.now();
let message = "resolved";
try {
  const client = await openMcpClient({
    command: process.execPath,
    args: [synthPath],
    env: { SYNTH_FLOOD: mode, SYNTH_PID_FILE: pidFile },
    timeoutMs: Number(timeoutMs),
  });
  await client.listTools();
} catch (err) {
  message = err instanceof Error ? err.message : String(err);
}
const elapsed = Date.now() - started;

const pid = Number(readFileSync(pidFile, "utf8"));
const deadline = Date.now() + 8000;
while (alive(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));

console.log(JSON.stringify({ message, elapsed, childGone: !alive(pid) }));
process.exit(0);
