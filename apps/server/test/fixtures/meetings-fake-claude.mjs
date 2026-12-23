import { appendFileSync, existsSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const flag = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? "") : null;
};

const log = process.env.MEETINGS_FAKE_CLAUDE_LOG;
const mode = process.env.MEETINGS_FAKE_CLAUDE_MODE ?? "";
const model = flag("--model");
const system = flag("--system-prompt") ?? flag("--append-system-prompt") ?? "";
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const record = (entry) => {
  if (log) appendFileSync(log, `${JSON.stringify({ pid: process.pid, model, ...entry })}\n`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

record({ kind: "spawn", argv, cwd: process.cwd(), env: { HUB_SKIP: process.env.HUB_SKIP ?? null, HUB_PORT: process.env.HUB_PORT ?? null, HUB_GUARD_SHELL: process.env.HUB_GUARD_SHELL ?? null, SECRET: process.env.MEETINGS_TEST_SECRET_TOKEN ?? null, NO_MEMORY: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? null, NO_CLAUDE_MD: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS ?? null } });

if (mode === "exit") {
  process.stderr.write("Not logged in. Run claude login first.\n");
  process.exit(2);
}

let turns = 0;
let started = false;

function startup() {
  if (started) return;
  started = true;
  if (flag("--settings") !== null && mode !== "nohooks") {
    emit({ type: "system", subtype: "hook_started", hook_name: "SessionStart:startup", hook_event: "SessionStart" });
  }
  emit({ type: "system", subtype: "init", model, mcp_servers: [] });
}

function once(name) {
  const marker = `${log}.${name}`;
  if (existsSync(marker)) return false;
  writeFileSync(marker, "1");
  return true;
}

const reply = (text, failed = false) => {
  emit({ type: "assistant", message: { content: [{ type: "text", text }] } });
  emit({
    type: "result",
    subtype: failed ? "error_during_execution" : "success",
    is_error: failed,
    result: failed ? "" : text,
    errors: failed ? ["the model failed"] : [],
    total_cost_usd: turns / 1000,
  });
};

function quickCards(prompt) {
  const cards = [...prompt.matchAll(/^\[(?:me|others)\] (.*\?)$/gm)].map((match) =>
    JSON.stringify({ question: match[1], answer: `answer: ${match[1]}`, confidence: match[1].includes("UNSURE") ? "check" : "known", sources: match[1].includes("SOURCED") ? ["docs/plan.md", "Verificar: perguntar ao time", "made/up.md"] : [] }),
  );
  return cards.length > 0 ? cards.join("\n") : "NONE";
}

async function respond(prompt) {
  if (prompt.includes("CRASH-NOW")) process.exit(3);
  if (prompt.includes("CRASH-ONCE") && once("crashed")) process.exit(3);
  if (prompt.includes("HANG-NOW")) return;
  if (prompt.startsWith("Warm-up")) return reply("NONE");
  if (prompt.includes("ECHO-BACK")) return reply(prompt);
  if (model === "sonnet") {
    if (prompt.startsWith("Prepare for the meeting")) {
      if (prompt.includes("PREPSLOW")) await sleep(2000);
      if (prompt.includes("PREPFAIL")) return reply("", true);
      return reply(
        JSON.stringify({
          brief: "BRIEF-MARKER the service deploys on Friday",
          glossary: ["Kubernetes"],
          cards: [{ question: "What is the deploy deadline?", answer: "Friday", confidence: "known", sources: ["docs/plan.md"] }],
        }),
      );
    }
    if (prompt.includes("DEEPSLOW")) await sleep(400);
    if (prompt.includes("DEEPFAIL")) return reply("", true);
    if (prompt.includes("DEEPGARBAGE")) return reply("I could not find anything {broken");
    const question = /<question-[0-9a-f]+>\n(.*)\n/.exec(prompt)?.[1] ?? "";
    return reply(JSON.stringify({ answer: `deep: ${question}`, confidence: "known", sources: ["src/a.ts"] }));
  }
  if (system.includes("preparation notes are ready")) {
    if (prompt.includes("REVIEWSLOW")) await sleep(1500);
    if (prompt.includes("REVIEWFAIL")) return reply("", true);
    const open = /<questions-[0-9a-f]+>\n([\s\S]*?)\n<\/questions-/.exec(prompt)?.[1] ?? "";
    const verdicts = open.split("\n").flatMap((line) => {
      const [, index, question] = /^(\d+)\. (.*)$/.exec(line) ?? [];
      if (question?.includes("REPHRASED")) return [JSON.stringify({ q: Number(index), sameAs: 1 })];
      if (question?.includes("COVERED")) return [JSON.stringify({ q: Number(index), answer: `reviewed: ${question}`, confidence: "known", sources: [] })];
      return [];
    });
    return reply(verdicts.join("\n") || "NONE");
  }
  if (system.includes("running summary")) {
    if (prompt.includes("SUMMARYSLOW")) await sleep(600);
    if (prompt.includes("SUMMARYHANG")) return;
    if (prompt.includes("SUMMARYFAIL")) return reply("", true);
    const lines = [...prompt.matchAll(/^\[(?:me|others)\] /gm)].length;
    return reply(JSON.stringify({ overview: `lines=${lines}`, decisions: ["ship it"], actions: ["write the plan"], openQuestions: [] }));
  }
  if (prompt.includes("GARBAGE")) return reply('{"question": "half a card');
  if (prompt.includes("QUICKSLOW")) await sleep(300);
  return reply(quickCards(prompt));
}

let buffer = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const prompt = JSON.parse(line).message.content.map((part) => part.text ?? "").join("");
    turns += 1;
    startup();
    record({ kind: "turn", prompt, system });
    await respond(prompt);
  }
}
