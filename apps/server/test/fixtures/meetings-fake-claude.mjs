import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const flag = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? "") : null;
};

const log = process.env.MEETINGS_FAKE_CLAUDE_LOG;
const mode = process.env.MEETINGS_FAKE_CLAUDE_MODE ?? "";
const model = flag("--model");
const promptFile = flag("--system-prompt-file") ?? flag("--append-system-prompt-file");
const system = promptFile !== null && existsSync(promptFile) ? readFileSync(promptFile, "utf8") : "";
const answering = argv.includes("--include-partial-messages");
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const record = (entry) => {
  if (log) appendFileSync(log, `${JSON.stringify({ pid: process.pid, model, lane: answering ? "answer" : flag("--settings") !== null ? "deep" : "text", ...entry })}\n`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

record({ kind: "spawn", system, argv, cwd: process.cwd(), env: { HUB_SKIP: process.env.HUB_SKIP ?? null, HUB_PORT: process.env.HUB_PORT ?? null, HUB_GUARD_SHELL: process.env.HUB_GUARD_SHELL ?? null, SECRET: process.env.MEETINGS_TEST_SECRET_TOKEN ?? null, NO_MEMORY: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? null, NO_CLAUDE_MD: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS ?? null } });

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

function gateCards(prompt) {
  const topics = [...prompt.matchAll(/^\[(?:me|others(?:: [^\]]*)?)\] (?!\(handled\))(.*TOPIC.*)$/gm)].map((match) => JSON.stringify({ question: `about ${match[1]}` }));
  return topics.length > 0 ? topics.join("\n") : "NONE";
}

const API_TEXT = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_1"}';

const apiError = () => {
  emit({ type: "result", subtype: "success", is_error: true, result: API_TEXT, total_cost_usd: turns / 1000 });
};

async function answer(prompt) {
  const question = /<question-[0-9a-f]+>\n(.*)\n/.exec(prompt)?.[1] ?? "";
  if (question.includes("ANSWERCRASH") && once("answer-crashed")) process.exit(3);
  if (question.includes("ANSWERHANG")) return;
  if (question.includes("ANSWERFAIL")) return reply("", true);
  if (question.includes("SECONDFAILS") && !once("second-fails")) return reply("", true);
  if (question.includes("ANSWEROVERLOAD")) return apiError();
  if (question.includes("ANSWERAPITEXT")) return reply(API_TEXT);
  if (question.includes("ANSWERJSON") && (!question.includes("ONCE") || once("answer-json"))) return reply('{"answer":"raw json"}');
  if (question.includes("ANSWEREMPTY")) return reply('~~meta {"confidence":"check"}');
  if (question.includes("SKIPCHAT")) return reply(`This is side talk.\n~~meta {"skip":true}`);
  if (question.includes("SKIPBODY")) return reply(`The port is 8443.\n~~meta {"skip":true,"project":true,"confidence":"known"}`);
  if (question.includes("SMALLTALK") && (prompt.includes('"skip": true') || question.includes("STUBBORN"))) return reply('~~meta {"skip":true}');
  const spoken = [...prompt.matchAll(/^\[(?:me|others(?:: [^\]]*)?)\] (.*)$/gm)].map((match) => match[1]).filter((line) => !/claud/i.test(line));
  const meta = JSON.stringify({
    ...(prompt.includes("without saying what about") ? { topic: spoken.length > 0 ? `about ${spoken.at(-1)}` : "" } : {}),
    ...(question.includes("MUDDY") && prompt.includes('Add "topic"') ? { topic: `Clean title of the ${question.split(" ").at(-1)}` } : {}),
    confidence: question.includes("UNSURE") ? "check" : "known",
    project: !question.includes("CHATTER"),
    sources: question.includes("SOURCED") ? ["docs/plan.md", "Verificar: perguntar ao time", "made/up.md"] : [],
  });
  const text = `answer: ${question}\nsecond line of detail\n~~meta ${meta}`;
  const pieces = text.match(/.{1,6}|\n/g) ?? [];
  for (const piece of pieces) {
    emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } });
    if (question.includes("ANSWERSLOW") || (prompt.includes("without saying what about") && prompt.includes("SLOWCALL"))) await sleep(40);
  }
  return reply(text);
}

async function check(prompt) {
  const question = /<question-[0-9a-f]+>\n(.*)\n/.exec(prompt)?.[1] ?? "";
  if (question.includes("CHECKSLOW")) await sleep(800);
  if (question.includes("CHECKFAIL")) return reply("", true);
  if (question.includes("CHECKGARBAGE") && (!question.includes("ONCE") || once("check-garbage"))) return reply("{broken");
  if (question.includes("STALEPREP") && prompt.includes("<prepared-")) {
    const verdict = question.includes("UNSURE") ? "unsettled" : "confirmed";
    return reply(JSON.stringify({ verdict, answer: "", sources: ["docs/new.md"], prepared: [{ number: 1, answer: "It moved to Monday." }, { number: 7, answer: "no such card" }, { number: 1, answer: "" }] }));
  }
  if (question.includes("UNSETTLED")) return reply(JSON.stringify({ verdict: "unsettled", answer: "", sources: [] }));
  if (question.includes("WRONG")) return reply(JSON.stringify({ verdict: "updated", answer: `corrected: ${question}`, sources: ["docs/plan.md", "o time"] }));
  return reply(JSON.stringify({ verdict: "confirmed", answer: "", sources: ["docs/plan.md"] }));
}

async function respond(prompt) {
  if (!answering && prompt.includes("CRASH-NOW")) process.exit(3);
  if (!answering && prompt.includes("CRASH-ONCE") && once("crashed")) process.exit(3);
  if (!answering && prompt.includes("HANG-NOW")) return;
  if (prompt.startsWith("Warm-up")) return reply("NONE");
  if (answering) {
    if (!prompt.startsWith("Context of this meeting") && !prompt.startsWith("Notes of this meeting")) return answer(prompt);
    if (prompt.includes("CONTEXTFAIL")) return reply("", true);
    return reply("READY");
  }
  if (prompt.includes("ECHO-BACK")) return reply(prompt);
  if (model === "sonnet") {
    if (prompt.startsWith("Check this meeting answer")) return check(prompt);
    if (prompt.startsWith("Prepare for the meeting")) {
      if (prompt.includes("PREPSLOW")) await sleep(2000);
      if (prompt.includes("PREPFAIL")) return reply("", true);
      if (prompt.includes("PREPGARBAGE") && (!prompt.includes("ONCE") || once("prep-garbage"))) return reply("{broken");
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
    if (prompt.includes("DEEPGARBAGE") && (!prompt.includes("ONCE") || once("deep-garbage"))) return reply("I could not find anything {broken");
    const question = /<question-[0-9a-f]+>\n(.*)\n/.exec(prompt)?.[1] ?? "";
    return reply(JSON.stringify({ answer: `deep: ${question}`, confidence: "known", sources: ["src/a.ts"] }));
  }
  if (system.includes("running summary")) {
    if (prompt.includes("SUMMARYSLOW")) await sleep(600);
    if (prompt.includes("SUMMARYHANG")) return;
    if (prompt.includes("SUMMARYFAIL")) return reply("", true);
    if (prompt.includes("SUMMARYGARBAGE") && (!prompt.includes("ONCE") || once("summary-garbage"))) return reply("{broken");
    const lines = [...prompt.matchAll(/^\[(?:me|others(?:: [^\]]*)?)\] /gm)].length;
    const people = [...prompt.matchAll(/PERSON (\w+)/g)].map((match) => ({ name: match[1], role: "", evidence: match[0] }));
    if (prompt.includes("SUMMARYNAMES")) {
      const speakers = [...new Set([...prompt.matchAll(/^\[others: ([^\]]+)\]/gm)].map((match) => match[1]))];
      return reply(JSON.stringify({ overview: `Spoke: ${speakers.join(", ")}`, decisions: [], actions: speakers.map((name) => `${name} sends the plan`), openQuestions: [], people: [] }));
    }
    return reply(JSON.stringify({ overview: `lines=${lines}`, decisions: ["ship it"], actions: ["write the plan"], openQuestions: [], people }));
  }
  if (prompt.includes("GARBAGE")) return reply('{"question": "half a card');
  if (prompt.includes("QUICKSLOW")) await sleep(300);
  return reply(gateCards(prompt));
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
