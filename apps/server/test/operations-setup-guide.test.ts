import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { serverDir } from "./helpers.js";
import { s2Sandbox, s2StartHub, type S2Hub } from "./helpers/s2-env.js";

const box = s2Sandbox("cch-ops-guide-", { HUB_DELEGATION: "1" });

type Guide = typeof import("../src/operations/setup-guide.js");
type Validation = typeof import("../src/operations/validation.js");
type Contract = typeof import("../src/operations/source-contract.js");
let guide: Guide;
let validation: Validation;
let contract: Contract;
let hub: S2Hub;
let dbHandle: import("better-sqlite3").Database;
let markdown: string;

before(async () => {
  guide = await import("../src/operations/setup-guide.js");
  validation = await import("../src/operations/validation.js");
  contract = await import("../src/operations/source-contract.js");
  dbHandle = (await import("../src/db.js")).db;
  markdown = guide.setupGuideMarkdown();
  hub = await s2StartHub(box);
  const res = await hub.http("PUT", "/delegation/settings", { features: { operations: true } });
  assert.equal(res.status, 200, res.text);
});

after(async () => {
  await hub.close();
  if (dbHandle.open) dbHandle.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

const jsonBlocks = (): unknown[] =>
  guide
    .buildSetupGuide()
    .sections.flatMap((section) => section.blocks)
    .flatMap((block) => (block.kind === "code" && block.language === "json" ? [JSON.parse(block.text) as unknown] : []));

const accepts = (run: () => unknown): void => void run();

const bounds = (label: string, ok: () => unknown, over: () => unknown, pattern: RegExp): void => {
  accepts(ok);
  assert.throws(over, pattern, label);
};

describe("setup guide structure", () => {
  it("has a version, unique section ids and renders every section", () => {
    const built = guide.buildSetupGuide();
    assert.equal(built.version, guide.SETUP_GUIDE_VERSION);
    const ids = built.sections.map((section) => section.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(ids, [
      "build-an-operation-in-6-steps",
      "overview",
      "working-with-the-hub",
      "concepts",
      "source-contract",
      "numbers-without-a-connector",
      "secrets",
      "presets",
      "agents",
      "chains-memory-decisions-alerts",
      "goals-and-limits",
      "decision-follow-up",
      "decision-actions",
      "reading-with-the-digest",
      "recommended-order",
      "limits",
      "common-errors",
      "using-operations-from-a-claude-session",
      "examples",
    ]);
    assert.match(markdown, new RegExp(`^# ${built.title}\\n\\nGuide version ${built.version}\\.`));
    for (const section of built.sections) assert.ok(markdown.includes(`## ${section.title}\n`), section.id);
    assert.equal(guide.renderGuideMarkdown(built), markdown);
  });

  it("stays within what an MCP answer can carry and declares a language on every code fence", () => {
    assert.ok(markdown.length <= 45_000, `${markdown.length} characters`);
    const fences = markdown.split("\n").filter((line) => line.startsWith("```"));
    assert.equal(fences.length % 2, 0);
    fences.forEach((line, index) => {
      if (index % 2 === 0) assert.match(line, /^```[a-z]+$/);
    });
  });

  it("is generic: no real paths, people, companies or products, and no em dash", () => {
    assert.doesNotMatch(markdown, /[A-Za-z]:\\/);
    assert.doesNotMatch(markdown, /\/Users\/|\/home\/|C:\//);
    assert.doesNotMatch(markdown, /\u2014/);
    assert.doesNotMatch(markdown, /@[a-z0-9-]+\.(com|io|org)/i);
  });

  it("covers every topic the setup needs", () => {
    for (const topic of [
      "project",
      "source contract",
      "source_health",
      "source_snapshot",
      "envFile",
      "hub-actions",
      "consults",
      "schedule",
      "chains",
      "Memory notes",
      "Decisions",
      "Alerts",
      "Recommended order",
      "Solo product",
      "Small SaaS",
      "Content site",
    ]) {
      assert.ok(markdown.toLowerCase().includes(topic.toLowerCase()), topic);
    }
  });

  it("names every Operations tool", () => {
    assert.equal(guide.OPERATIONS_MCP_TOOLS.length, 32);
    for (const tool of guide.OPERATIONS_MCP_TOOLS) assert.ok(markdown.includes(tool), tool);
  });

  it("follows the recommended order from projects to chain", () => {
    const order = markdown.slice(markdown.indexOf("## Recommended order"), markdown.indexOf("## Validation rules and limits"));
    const steps = ["Projects:", "Sources:", "Env files:", "Test:", "Collect:", "Agents as draft:", "Run now:", "Activate:", "Chain:"];
    const positions = steps.map((step) => order.indexOf(step));
    assert.ok(positions.every((position) => position >= 0));
    assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  });
});

describe("setup guide statements stay true", () => {
  it("states the memory eviction rule, null chain fields, paused creation and the refusal codes", () => {
    assert.ok(markdown.includes("the least recently confirmed note is evicted"));
    assert.ok(markdown.includes("`description` and `schedule` may be null"));
    assert.ok(markdown.includes("Creating a chain (no id) always creates it paused: activate it with ops_chain_state"));
    assert.ok(markdown.includes("A manual run (ops_chain_run) is allowed while the chain is paused"));
    for (const code of ["busy", "paused", "archived", "not-active"]) assert.ok(markdown.includes("`" + code + "`"), code);
  });

  it("matches the final contracts: similar decisions, chain merge, in-chain, cancel on pause, ask wait, env names", () => {
    assert.ok(markdown.includes('the tool answers `outcome: "similar"` with up to 3 candidates'));
    assert.ok(markdown.includes("`decisionId` of an open candidate"));
    assert.ok(markdown.includes("`distinct: true`"));
    assert.ok(markdown.includes("(`similarTo`)"));
    assert.doesNotMatch(markdown, /very similar question raises the count/);
    assert.ok(markdown.includes("merges a partial config into the stored one"));
    assert.ok(markdown.includes("Pausing or archiving a chain cancels its active run"));
    assert.ok(markdown.includes("ops_agent_state answers with the code `in-chain`"));
    assert.ok(markdown.includes("collaboration that agent started with ops_ask in `now` mode"));
    assert.ok(markdown.includes("exactly `.env` or `<name>.env`"));
    assert.doesNotMatch(markdown, /\.env\.<name>`, for example/);
    assert.ok(markdown.includes("ops_settings returns only presetDirs"));
    assert.ok(markdown.includes("exact occurrence of one of that source's env values of 6 or more characters"));
    assert.ok(markdown.includes("returned exactly as stored"));
    assert.doesNotMatch(markdown, /or looks like a credential/);
    assert.ok(markdown.includes("replace [set] with the real value, or keep secrets in the env file"));
  });

  it("tells the model what to do with an already resolved similar candidate", () => {
    assert.ok(markdown.includes("the `decisionId` of an open candidate to add evidence to it"));
    assert.ok(markdown.includes("When the candidate is already resolved, `distinct: true` is for a decision that is really different"));
    assert.ok(markdown.includes("nothing to do, it is settled (passing its `decisionId` would only return similar again)"));
  });

  it("documents the known limit of the mask honestly, in the guide and in DELEGATION.md", () => {
    const delegation = readFileSync(join(serverDir, "DELEGATION.md"), "utf8");
    for (const text of [markdown, delegation]) {
      assert.ok(text.includes("keeps secret values out of the model's context in normal use"));
      assert.ok(text.includes("not a boundary against a caller that deliberately reconfigures a source's command to print its own environment"));
      assert.ok(text.includes("whoever can configure a source's command can read what that command receives"));
      assert.ok(text.includes("Secrets belong in the env file, which only the user edits."));
    }
  });

  it("builds its numbers from the contract constants of this tree", async () => {
    const decisions = await import("../src/operations/decision-store.js");
    const deferred = await import("../src/operations/deferred-store.js");
    const memory = await import("../src/operations/agent-memory.js");
    const types = await import("../src/operations/types.js");
    assert.equal(guide.GUIDE_LIMITS.resolvedWindowDays, decisions.RESOLVED_WINDOW_DAYS);
    assert.equal(guide.GUIDE_LIMITS.topicRule, decisions.TOPIC_RE.source);
    assert.equal(guide.GUIDE_LIMITS.deferredPerPair, deferred.DEFERRED_PER_PAIR);
    assert.equal(guide.GUIDE_LIMITS.notesPerRun, memory.MAX_NOTES_PER_RUN);
    assert.equal(guide.GUIDE_LIMITS.chainStagesMax, types.CHAIN_MAX_STAGES);
    assert.equal(guide.GUIDE_LIMITS.areaMax, validation.AREA_MAX);
    assert.ok(markdown.includes(`word overlap of ${decisions.SIMILARITY_THRESHOLD} or more`));
  });

  it("says how to retire things, where preset folders are set and that secrets are masked", () => {
    assert.ok(markdown.includes("There is no tool to retire a source or remove a project"));
    assert.ok(markdown.includes("ops_agent_state (archived)"));
    assert.ok(markdown.includes("ops_chain_state (archived)"));
    assert.ok(markdown.includes("read with ops_settings and set with ops_save_settings"));
    assert.ok(markdown.includes("[set]") && markdown.includes("[redacted]"));
    assert.ok(markdown.includes("refuse a field they do not take"));
    assert.doesNotMatch(markdown, /set its state to archived/);
  });
});

describe("setup guide examples are real", () => {
  it("embeds a source_health example that the Hub contract parser accepts", () => {
    const health = jsonBlocks().find((block) => (block as { credential?: unknown }).credential !== undefined);
    assert.ok(health);
    assert.equal(contract.parseSourceHealth(health).contractVersion, contract.SOURCE_CONTRACT_VERSION);
  });

  it("embeds a source_snapshot example that the Hub contract parser accepts", () => {
    const snapshot = jsonBlocks().find((block) => (block as { series?: unknown }).series !== undefined);
    assert.ok(snapshot);
    const parsed = contract.parseSourceSnapshot(snapshot);
    assert.equal(parsed.series[0]?.points[1]?.value, null);
    assert.equal(parsed.series[0]?.points[1]?.completeness, "unknown");
  });

  it("embeds an agent config that the Hub validator accepts and that defaults to read level", () => {
    const agent = jsonBlocks().find((block) => (block as { objective?: unknown }).objective !== undefined);
    assert.ok(agent);
    const parsed = validation.parseAgentConfig(agent);
    assert.equal(parsed.permissions?.level, "read");
    assert.equal(parsed.schedule?.kind, "weekdays");
  });
});

describe("setup guide numbers match the validators", () => {
  it("names, text and list limits", () => {
    const { nameMax, textMax, listMax } = guide.GUIDE_LIMITS;
    bounds("name", () => validation.parseName("n".repeat(nameMax), "name"), () => validation.parseName("n".repeat(nameMax + 1), "name"), /at most 120/);
    bounds("text", () => validation.requiredText("t".repeat(textMax), "text"), () => validation.requiredText("t".repeat(textMax + 1), "text"), /at most 20000/);
    bounds("list", () => validation.stringList(Array.from({ length: listMax }, () => "a"), "list"), () => validation.stringList(Array.from({ length: listMax + 1 }, () => "a"), "list"), /at most 200/);
  });

  it("agent limits and their defaults", async () => {
    const { DEFAULT_AGENT_LIMITS } = await import("../src/operations/types.js");
    const { maxTurnsMax, maxDurationMinMax } = guide.GUIDE_LIMITS;
    bounds("turns", () => validation.parseAgentLimits({ maxTurns: maxTurnsMax }), () => validation.parseAgentLimits({ maxTurns: maxTurnsMax + 1 }), /between 1 and 200/);
    bounds("duration", () => validation.parseAgentLimits({ maxDurationMin: maxDurationMinMax }), () => validation.parseAgentLimits({ maxDurationMin: maxDurationMinMax + 1 }), /between 1 and 240/);
    assert.deepEqual(validation.parseAgentLimits({}), DEFAULT_AGENT_LIMITS);
    assert.ok(markdown.includes(`1-${maxTurnsMax} (default ${DEFAULT_AGENT_LIMITS.maxTurns})`));
    assert.ok(markdown.includes(`1-${maxDurationMinMax} (default ${DEFAULT_AGENT_LIMITS.maxDurationMin})`));
  });

  it("collect settings, triggers and schedules read from the code", async () => {
    const { DEFAULT_COLLECT_SETTINGS } = await import("../src/operations/types.js");
    const schedule = await import("../src/routine-schedule.js");
    bounds("every", () => validation.parseCollectSettings({ everyHours: validation.MAX_COLLECT_EVERY_HOURS }), () => validation.parseCollectSettings({ everyHours: validation.MAX_COLLECT_EVERY_HOURS + 1 }), /between 1 and 168/);
    bounds("lookback", () => validation.parseCollectSettings({ lookbackDays: validation.MAX_LOOKBACK_DAYS }), () => validation.parseCollectSettings({ lookbackDays: validation.MAX_LOOKBACK_DAYS + 1 }), /between 1 and 400/);
    bounds("threshold", () => validation.parseCollectSettings({ changeThresholdPct: validation.MAX_CHANGE_THRESHOLD_PCT }), () => validation.parseCollectSettings({ changeThresholdPct: validation.MAX_CHANGE_THRESHOLD_PCT + 1 }), /between 0 and 1000/);
    bounds("debounce", () => validation.parseAgentTriggers({ debounceHours: validation.MAX_DEBOUNCE_HOURS }), () => validation.parseAgentTriggers({ debounceHours: validation.MAX_DEBOUNCE_HOURS + 1 }), /between 0 and 720/);
    assert.equal(schedule.parseSchedule({ kind: "interval", everyHours: schedule.INTERVAL_HOURS_MAX }) instanceof Object, true);
    assert.equal(typeof schedule.parseSchedule({ kind: "interval", everyHours: schedule.INTERVAL_HOURS_MAX + 1 }), "string");
    assert.ok(markdown.includes(`1-${validation.MAX_COLLECT_EVERY_HOURS} (default ${DEFAULT_COLLECT_SETTINGS.everyHours})`));
    assert.ok(markdown.includes(`1-${validation.MAX_LOOKBACK_DAYS} (default ${DEFAULT_COLLECT_SETTINGS.lookbackDays})`));
    assert.ok(markdown.includes(`0-${validation.MAX_CHANGE_THRESHOLD_PCT} (default ${DEFAULT_COLLECT_SETTINGS.changeThresholdPct})`));
    assert.ok(markdown.includes(`${schedule.INTERVAL_HOURS_MIN}-${schedule.INTERVAL_HOURS_MAX}`));
  });

  it("project slugs", async () => {
    const { SLUG_MAX } = await import("../src/operations/project-slug.js");
    bounds("slug", () => validation.parseSlug("s".repeat(SLUG_MAX), "slug"), () => validation.parseSlug("s".repeat(SLUG_MAX + 1), "slug"), /1-40/);
    assert.ok(markdown.includes(`up to ${SLUG_MAX} characters`));
  });

  it("source mode, kind and state names come from the types", async () => {
    const types = await import("../src/operations/types.js");
    for (const name of [...types.SOURCE_KINDS, ...types.SOURCE_MODES, ...types.SOURCE_STATES, ...types.AGENT_STATES, ...types.PERMISSION_LEVELS, ...types.DECISION_STATUSES]) {
      assert.ok(markdown.includes(name), name);
    }
  });
});

describe("setup guide error templates", () => {
  it("quotes the messages the Hub produces", async () => {
    const { REMOTE_MCP_PROBLEM, SNAPSHOTS_NEED_COLLECT } = validation;
    const { RESERVED_SERVER_PROBLEM } = await import("../src/operations/profile.js");
    const { NO_DATA_ERROR } = await import("../src/operations/collector.js");
    for (const message of [REMOTE_MCP_PROBLEM, SNAPSHOTS_NEED_COLLECT, RESERVED_SERVER_PROBLEM, NO_DATA_ERROR]) assert.ok(markdown.includes(message), message);
    const check = readFileSync(join(serverDir, "src", "operations", "source-check.ts"), "utf8");
    assert.ok(check.includes("collect mode needs source_health and source_snapshot"));
    assert.ok(markdown.includes("collect mode needs source_health and source_snapshot"));
  });

  it("explains every run refusal code the runner can raise", () => {
    for (const code of ["busy", "paused", "not-active", "archived", "run-limit", "plugin-off"]) assert.ok(markdown.includes(`\`${code}\``), code);
    const runner = readFileSync(join(serverDir, "src", "operations", "runner.ts"), "utf8");
    for (const code of ["plugin-off", "paused", "archived", "not-active", "busy", "run-limit"]) assert.ok(runner.includes(`"${code}"`), code);
  });
});

describe("setup guide sections on limits, follow-ups and the digest", () => {
  const sectionText = (title: string): string => {
    const start = markdown.indexOf(`## ${title}`);
    assert.ok(start >= 0, title);
    const end = markdown.indexOf("\n## ", start + 4);
    return markdown.slice(start, end < 0 ? markdown.length : end);
  };

  it("explains goals and limits with the rules the Hub enforces", () => {
    const text = sectionText("Goals and limits");
    for (const word of ["criticalMin <= min <= max <= criticalMax", "`showOnHome`", "up to 12 pins and at most 6", "never a breach", "so far", "Monitor", "2 evaluations in a row", "within 6 hours", "`stale`", "never lost", "30 warning or info notifications", "`triggers.onBreach`", "`goal.progressPct`", "Pausing Operations does not stop it", "`counts.breaches`"]) {
      assert.ok(text.toLowerCase().includes(word.toLowerCase()), word);
    }
    assert.ok(guide.GUIDE_LIMITS.monitorDailyCap === 30 && guide.GUIDE_LIMITS.keyMetricsMax === 12 && guide.GUIDE_LIMITS.keyMetricsHomeMax === 6);
  });

  it("explains decision follow-up and that no tool writes an outcome", () => {
    const text = sectionText("Decision follow-up");
    for (const word of ["`followUpInDays` 1-365", "`followUp: due`", "`counts.followUpsDue`", "No tool of this Hub writes an outcome", "follow-up due: check whether it happened", "never writes the outcome itself", "2000 characters"]) assert.ok(text.includes(word), word);
  });

  it("explains the actions on decision options, who can run them and why a run can be refused", () => {
    const text = sectionText("Actions on decision options");
    for (const word of ["`investigate`", "`delegate`", "`hub-actions` level", "At most one action per option and 5 per decision", "Options that mean waiting, accepting or doing nothing carry no action", "Never put a credential", "an invalid action is dropped", "only a person can start an action", "No tool of this Hub starts or marks an action", "exactly the text stored", "`paused`", "`agent-unavailable`", "`run-limit`", "`workspace-missing`", "`already-ran`", "`actionRun`", "follow-up due", "cut at 300 characters", "a near duplicate of an existing option is not added", "from any decision in the Hub app, even when no option carries an action", "no tool and no agent can do this", "`actionRun.origin` \"owner\"", "`actionHistory` keeps the last 5 runs, newest first"]) assert.ok(text.includes(word), word);
  });

  it("explains the digest, the order of reading and what it never does", () => {
    const text = sectionText("Reading cheaply with the digest");
    for (const word of ["6000 characters", "top 12", "top 8", "top 10", "10th to 90th percentile", "at most 11", "needs 6 of them", "rises at every step", "renewal", "14 days or less", "never 0", "`omitted`", "ops_digest, then ops_metrics", "count as used by the run"]) assert.ok(text.includes(word), word);
  });

  it("mentions the token limit meaning, the breach trigger and pattern env keys where they belong", () => {
    assert.ok(markdown.includes("does not count cache reads"));
    assert.ok(markdown.includes("tokensCounted and tokensIn"));
    assert.ok(markdown.includes("`triggers.onBreach` (true or false, default false)"));
    assert.ok(markdown.includes("`STRIPE_<ACCOUNT>_API_KEY`"));
    assert.ok(markdown.includes('the author "Monitor"'));
  });
});

describe("GET /setup-guide", () => {
  it("serves the markdown and the version", async () => {
    const res = await hub.http("GET", "/delegation/operations/setup-guide");
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json, { markdown, version: guide.SETUP_GUIDE_VERSION });
  });
});

describe("setup guide build steps and table files", () => {
  const sectionText = (title: string): string => {
    const start = markdown.indexOf(`## ${title}`);
    assert.ok(start >= 0, title);
    const end = markdown.indexOf("\n## ", start + 4);
    return markdown.slice(start, end < 0 ? markdown.length : end);
  };

  const snippets = (text: string): Record<string, unknown>[] =>
    [...text.matchAll(/`(\{[^`]*\})`/g)].flatMap((match) => {
      try {
        return [JSON.parse((match[1] as string).replaceAll("<widgets>", "[]")) as Record<string, unknown>];
      } catch {
        return [];
      }
    });

  it("opens with the six steps in order, each naming its tool", () => {
    assert.ok(markdown.indexOf("## Build an operation in 6 steps") < markdown.indexOf("## What Operations does"));
    const text = sectionText("Build an operation in 6 steps");
    const positions = ["1. Projects (ops_save_project)", "2. Sources (ops_save_source)", "3. Collect (ops_source_test", "4. Dashboard (ops_dashboard", "5. Numbers to watch (ops_save_project", "6. Assistants and a chain (ops_save_agent"].map((step) => text.indexOf(step));
    assert.ok(positions.every((position) => position >= 0));
    assert.deepEqual([...positions].sort((a, b) => a - b), positions);
    for (const tool of ["ops_save_dashboard", "ops_dashboard_catalog", "ops_dashboard_versions", "ops_dashboard_revert", "ops_save_chain"]) assert.ok(text.includes(tool), tool);
  });

  it("gives examples that the Hub validators accept", async () => {
    const layoutLib = await import("../src/operations/dashboard-layout.js");
    const metrics = await import("../src/operations/key-metrics.js");
    const found = snippets(sectionText("Build an operation in 6 steps"));
    const folder = found.find((item) => item.name === "Costs files");
    assert.ok(folder);
    const source = validation.parseSourceInput(folder);
    assert.deepEqual([source.kind, source.mode], ["path", "collect"]);
    const widgets = found.filter((item) => item.type === "kpi" || item.type === "allocation");
    assert.equal(widgets.length, 2);
    assert.ok(found.some((item) => item.layout !== undefined));
    const layout = { version: 1, pages: [{ id: "overview", title: "Overview", sections: [{ title: "Costs", widgets }] }] };
    assert.equal(layoutLib.parseLayout(layout).layout.pages[0]?.sections[0]?.widgets.length, 2);
    const pins = found.find((item) => Array.isArray(item.keyMetrics));
    assert.ok(pins);
    const parsed = metrics.parseKeyMetrics(pins.keyMetrics, "keyMetrics");
    assert.deepEqual([parsed[0]?.limits?.max, parsed[0]?.watch?.direction], [500, "up"]);
    const agent = found.find((item) => item.name === "Weekly review");
    assert.ok(agent);
    assert.equal(validation.parseAgentConfig(agent.config).permissions, undefined);
    assert.ok(found.some((item) => item.name === "Morning"));
  });

  it("describes the table files with the limits of the reader and an example the reader accepts", async () => {
    const tables = await import("../src/operations/table-files.js");
    const text = sectionText("Numbers without a connector");
    for (const word of ["*.metrics.csv", "`metric`", "`value`", "`from`", "`to`", "`unit`", "`project`", "`completeness`", "1.234,56", "dimension", "RFC 4180", "5 MB and 20000 rows per file", "500 series per source", "20 files", "line 14: value is not a number", "identifying field"]) assert.ok(text.includes(word), word);
    const open = text.indexOf("```csv") + "```csv\n".length;
    const csv = text.slice(open, text.indexOf("```", open));
    const parsed = tables.parseTableFile("example.metrics.csv", csv, "2026-12-01", []);
    assert.equal(parsed.skipped, null);
    assert.equal(parsed.rowsSkipped, 0);
    assert.equal(parsed.series.size, 2);
  });

  it("explains any MCP server in tools-only mode and in collect mode", () => {
    const text = sectionText("Build an operation in 6 steps");
    for (const word of ["Any MCP server", "Tools-only mode", "tools/list", "stdio bridge", "Collect mode needs the source contract"]) assert.ok(text.includes(word), word);
  });
  it("states the project rule, the fixed rates and the target currency of the allocation widget", () => {
    const text = sectionText("Build an operation in 6 steps");
    for (const word of ["a project is only an explicit one", "source links are ignored", "`rates`", "`currency`", "fixed rate"]) assert.ok(text.includes(word), word);
  });
});
