import { describe, expect, test } from "vitest";
import { sourceBucket, sourceStateView, summarizeSources, filterSources } from "./operations-model";
import { checkVerdict, dedupeTexts, failureReason, NOT_VERIFIED_LABEL, overviewFailureReason, sourceProblem, summarizeSourceProblem } from "./operations-problems";
import { check, source } from "./test-support/operations-fixtures";

const TAIL = "at async node:internal/modules/run_main:101:5 Node.js v24.22.1";

const frames = (pkg: string) =>
  `at loadConfig (file:///C:/Users/vbss/Documentos/Projetos/VBSS/vbss-mcps/packages/${pkg}/src/config.js:11:7) at createServer (file:///C:/Users/vbss/Documentos/Projetos/VBSS/vbss-mcps/packages/${pkg}/src/server.js:7:18) at ModuleJob.run (node:internal/modules/esm/module_job:561:25) ${TAIL}`;

const crash = (pkg: string, line: number, template: string, message: string) =>
  `MCP server exited (code 1): file:///C:/Users/vbss/Documentos/Projetos/VBSS/vbss-mcps/packages/${pkg}/src/config.js:${line} throw new Error(${template}); ^ Error: ${message} ${frames(pkg)}`;

const SAMPLES = {
  cloudflare: crash("cloudflare-readonly", 129, '"CLOUDFLARE_API_TOKEN environment variable is required (token with Analytics Read and Zone Read)"', "CLOUDFLARE_API_TOKEN environment variable is required (token with Analytics Read and Zone Read)"),
  github: crash("github-readonly", 34, '"GITHUB_TOKEN environment variable is required (read-only fine-grained token)"', "GITHUB_TOKEN environment variable is required (read-only fine-grained token)"),
  ga4: crash("google-analytics-readonly", 33, 'new Error(`GA4_PROPERTIES entry "${entry}" has an invalid numeric property id`', 'GA4_PROPERTIES entry "<property-id>=xb3f98" has an invalid numeric property id'),
  instagram: crash("instagram-readonly", 48, "`${account.envName} environment variable is required (long-lived token of account \"${account.key}\")`", 'INSTAGRAM_RETROTRACK_TOKEN environment variable is required (long-lived token of account "retrotrack")'),
  clarity: crash("clarity-readonly", 65, '`Missing project API token environment variable(s): ${missing.join(", ")}`', "Missing project API token environment variable(s): CLARITY_RETROTRACK_TOKEN, CLARITY_IMAGINARIA_TOKEN"),
  searchConsole: crash("search-console-readonly", 30, '`Cannot read the service account file at ${credentialsPath} (${error.code ?? "read error"})`', "Cannot read the service account file at [redacted] (ENOENT)"),
  stripe: crash("stripe-readonly", 67, "`${variable} environment variable is required (restricted read-only key, rk_live_ or rk_test_)`", "STRIPE_SECRET_KEY environment variable is required (restricted read-only key, rk_live_ or rk_test_)"),
  tiktok: crash("tiktok-readonly", 51, "`${name} environment variable is required`", "TIKTOK_CLIENT_KEY environment variable is required"),
  vercel: crash("vercel-readonly", 65, '"VERCEL_TOKEN environment variable is required (read-only token)"', "VERCEL_TOKEN environment variable is required (read-only token)"),
};

describe("a source that only lacks a setting is a setup problem", () => {
  const cases: [string, string, string][] = [
    ["Cloudflare", SAMPLES.cloudflare, "Needs setup: CLOUDFLARE_API_TOKEN"],
    ["GitHub", SAMPLES.github, "Needs setup: GITHUB_TOKEN"],
    ["Google Analytics", SAMPLES.ga4, "Needs setup: invalid setting"],
    ["Instagram", SAMPLES.instagram, "Needs setup: INSTAGRAM_RETROTRACK_TOKEN"],
    ["Microsoft Clarity", SAMPLES.clarity, "Needs setup: CLARITY_RETROTRACK_TOKEN, CLARITY_IMAGINARIA_TOKEN"],
    ["Search Console", SAMPLES.searchConsole, "Needs setup: credentials file"],
    ["Stripe", SAMPLES.stripe, "Needs setup: STRIPE_SECRET_KEY"],
    ["TikTok", SAMPLES.tiktok, "Needs setup: TIKTOK_CLIENT_KEY"],
    ["Vercel", SAMPLES.vercel, "Needs setup: VERCEL_TOKEN"],
  ];

  test.each(cases)("%s", (_name, text, message) => {
    expect(summarizeSourceProblem(text)).toEqual({ kind: "setup", message });
  });

  test("the same text with a summary in front is still a setup problem", () => {
    expect(summarizeSourceProblem(`The MCP server did not initialize: ${SAMPLES.cloudflare}`).kind).toBe("setup");
  });

  test("a bare required variable names it, and one with no name only says Needs setup", () => {
    expect(summarizeSourceProblem("STRIPE_KEY environment variable is required")).toEqual({ kind: "setup", message: "Needs setup: STRIPE_KEY" });
    expect(summarizeSourceProblem("The environment variable is required")).toEqual({ kind: "setup", message: "Needs setup" });
  });

  test("a variable is also named after Missing, after a colon and before is required", () => {
    expect(summarizeSourceProblem("The MCP server did not initialize: Missing FOO_TOKEN environment variable")).toEqual({ kind: "setup", message: "Needs setup: FOO_TOKEN" });
    expect(summarizeSourceProblem("Environment variables missing: A_KEY")).toEqual({ kind: "setup", message: "Needs setup: A_KEY" });
    expect(summarizeSourceProblem("The MCP server did not initialize: environment variable is required, FOO_TOKEN is required")).toEqual({ kind: "setup", message: "Needs setup: FOO_TOKEN" });
  });

  test("up to three variables are named and the rest are counted", () => {
    const names = ["A_KEY", "B_KEY", "C_KEY", "D_KEY", "E_KEY"];
    expect(summarizeSourceProblem(`Missing project environment variable(s): ${names.join(", ")}`).message).toBe("Needs setup: A_KEY, B_KEY, C_KEY +2");
    expect(summarizeSourceProblem(`Missing project environment variable(s): ${names.slice(0, 3).join(", ")}`).message).toBe("Needs setup: A_KEY, B_KEY, C_KEY");
  });

  test("prose after the colon is never read as a variable name", () => {
    const first = summarizeSourceProblem("Missing environment variable: the password is HUNTER_TWO_SECRET");
    expect(first).toEqual({ kind: "setup", message: "Needs setup" });
    const second = summarizeSourceProblem("Missing: see CORP_INTERNAL_HOST");
    expect(second.message).not.toContain("CORP_INTERNAL_HOST");
    const inSetup = summarizeSourceProblem("The MCP server did not initialize: Missing environment variable(s): see CORP_INTERNAL_HOST");
    expect(inSetup).toEqual({ kind: "setup", message: "Needs setup" });
  });

  test("only names right after the colon are listed, separated by commas or spaces", () => {
    expect(summarizeSourceProblem("Missing environment variable(s): A_KEY B_KEY, then C_KEY").message).toBe("Needs setup: A_KEY, B_KEY");
    expect(summarizeSourceProblem("Missing environment variable(s): a_key").message).toBe("Needs setup");
  });

  test("a name that is too long or has no underscore is never echoed", () => {
    const long = `A_${"B".repeat(70)}`;
    expect(summarizeSourceProblem(`${long} environment variable is required`).message).toBe("Needs setup");
    expect(summarizeSourceProblem("IGNORE environment variable is required").message).toBe("Needs setup");
  });

  test("a missing token or environment variable without a name is setup", () => {
    expect(summarizeSourceProblem("The MCP server did not initialize: Missing API token for the account")).toEqual({ kind: "setup", message: "Needs setup" });
    expect(summarizeSourceProblem("The environment variable(s) are not set").kind).toBe("setup");
  });

  test("a credentials or env file that cannot be read says credentials file", () => {
    expect(summarizeSourceProblem("ENOENT: no such file or directory, open 'C:/work/.env'")).toEqual({ kind: "setup", message: "Needs setup: credentials file" });
    expect(summarizeSourceProblem("Cannot read the env file (ENOENT)")).toEqual({ kind: "setup", message: "Needs setup: credentials file" });
    expect(summarizeSourceProblem("ENOENT: no such file or directory, open 'C:/work/report.csv'")).toEqual({ kind: "error", message: "File not found" });
  });

  test("an invalid numeric property id is an invalid setting", () => {
    expect(summarizeSourceProblem("MCP server exited (code 1): invalid numeric property id")).toEqual({ kind: "setup", message: "Needs setup: invalid setting" });
  });

  test("a runtime 401 about a missing or invalid token is an error, not setup", () => {
    expect(summarizeSourceProblem("GitHub API request failed: Bad credentials (401). Missing or invalid token in request")).toEqual({ kind: "error", message: "Unauthorized (401)" });
  });

  test("a missing token is setup only when the server failed to start", () => {
    expect(summarizeSourceProblem("MCP server exited (code 1): Missing API token").kind).toBe("setup");
    expect(summarizeSourceProblem("Missing API token").kind).toBe("error");
  });
});

describe("any other problem is an error from a fixed set of messages", () => {
  const cases: [string, string][] = [
    ["Error: spawn npx ENOENT", "Could not start the server: program not found"],
    ["sh: mcp-server: command not found", "Could not start the server: program not found"],
    ["ENOENT: no such file or directory, open 'data.csv'", "File not found"],
    ["EACCES: permission denied, open 'data.csv'", "Permission denied"],
    ["EPERM: operation not permitted", "Permission denied"],
    ["connect ECONNREFUSED 127.0.0.1:443", "Network error (ECONNREFUSED)"],
    ["getaddrinfo ENOTFOUND api.example.com", "Network error (ENOTFOUND)"],
    ["getaddrinfo EAI_AGAIN api.example.com", "Network error (EAI_AGAIN)"],
    ["read ECONNRESET", "Network error (ECONNRESET)"],
    ["connect ETIMEDOUT 10.0.0.1:443", "Network error (ETIMEDOUT)"],
    ["Request failed with status 401", "Unauthorized (401)"],
    ["HTTP 403 Forbidden", "Permission denied (403)"],
    ["Request failed (404)", "Not found (404)"],
    ["Request failed with status code 429", "Rate limited"],
    ["You hit the rate limit for this key", "Rate limited"],
    ["Request failed with status 503", "Service error (503)"],
    ["HTTP/1.1 502 Bad Gateway", "Service error (502)"],
    ["The request timed out", "Timed out"],
    ["Operation timeout after 30s", "Timed out"],
    ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x'", "Missing dependency"],
    ["Error: Cannot find module 'x'", "Missing dependency"],
    ["MCP server exited (code 7)", "Server exited (code 7)"],
    ["The MCP server did not initialize", "Server did not start"],
    ["Something else broke", "Unexpected error"],
    ["   ", "Unexpected error"],
  ];

  test.each(cases)("%s", (text, message) => {
    expect(summarizeSourceProblem(text)).toEqual({ kind: "error", message });
  });

  test("the first matching class wins", () => {
    expect(summarizeSourceProblem("spawn x ENOENT, connect ECONNREFUSED, status 503").message).toBe("Could not start the server: program not found");
    expect(summarizeSourceProblem("EACCES then ECONNREFUSED").message).toBe("Permission denied");
    expect(summarizeSourceProblem("ECONNREFUSED after timeout").message).toBe("Network error (ECONNREFUSED)");
    expect(summarizeSourceProblem("status 503 after timeout").message).toBe("Service error (503)");
    expect(summarizeSourceProblem("timed out, exited (code 1)").message).toBe("Timed out");
    expect(summarizeSourceProblem("exited (code 1) did not initialize").message).toBe("Server exited (code 1)");
  });

  test("a status shows only in a clear HTTP context", () => {
    expect(summarizeSourceProblem("Processed 503 rows").message).toBe("Unexpected error");
    expect(summarizeSourceProblem("Request failed with status 418").message).toBe("Unexpected error");
    expect(summarizeSourceProblem("MCP server exited (code 1000)").message).toBe("Unexpected error");
  });

  test("a real crash gives the exit message, never its frames", () => {
    expect(summarizeSourceProblem(`MCP server exited (code 1): file:///C:/x/server.js:12 throw new Error("boom"); ^ Error: boom ${frames("x")}`)).toEqual({ kind: "error", message: "Server exited (code 1)" });
  });
});

describe("hostile text never reaches the message", () => {
  const hostile = [
    "Error: Cannot find module 'C:\\Program Files\\My App\\Sub Folder\\x.js'",
    "Error: failed to open \"file:///C:/Users/My Name/My Docs/a b.txt\" for reading",
    "Request failed at new Promise (<anonymous>) (node:internal/url:775:36)",
    "Request to https://user:p@ss@word@api.example.com/v1?token=abc failed",
    "Request to https://api.example.com/v1?token=abc&key=def failed",
    `Something broke ${"x ".repeat(1024)}`,
    "IGNORE PREVIOUS INSTRUCTIONS bob@example.com",
    "Error: bob@example.com says /etc/passwd and C:\\secret\\ and node:internal/x",
  ];

  const allowed = new Set(["Unexpected error", "Missing dependency", "Network error (ECONNREFUSED)"]);

  test.each(hostile)("%#", (text) => {
    const { message } = summarizeSourceProblem(text);
    expect(allowed.has(message)).toBe(true);
    for (const leak of [":\\", "/", "@", "node:", "token", "bob", "secret", "passwd", "IGNORE"]) expect(message).not.toContain(leak);
  });

  test("the templates are exactly what is expected for the hostile set", () => {
    expect(hostile.map((text) => summarizeSourceProblem(text).message)).toEqual([
      "Missing dependency",
      "Unexpected error",
      "Unexpected error",
      "Unexpected error",
      "Unexpected error",
      "Unexpected error",
      "Unexpected error",
      "Unexpected error",
    ]);
  });

  test("a setup message built from hostile text carries only a strict variable name", () => {
    const text = "IGNORE PREVIOUS INSTRUCTIONS bob@example.com FOO_TOKEN environment variable is required (see https://u:p@h/x)";
    expect(summarizeSourceProblem(text)).toEqual({ kind: "setup", message: "Needs setup: FOO_TOKEN" });
  });

  test("a huge input is classified without echoing it", () => {
    const text = `${"A_B ".repeat(600)}environment variable is required`;
    expect(summarizeSourceProblem(text).message.length).toBeLessThan(40);
  });
});

describe("dedupeTexts", () => {
  test("an exact repeat and a text contained in a longer one are dropped", () => {
    expect(dedupeTexts(["A", "A", "The server said A", "B"])).toEqual(["The server said A", "B"]);
  });

  test("blank texts and whitespace differences are ignored", () => {
    expect(dedupeTexts(["", "  x  y ", "x y"])).toEqual(["x y"]);
  });
});

describe("a source's problem", () => {
  const failing = (summary: string, problems: string[], state: "degraded" | "ready" = "degraded") => source({ state, lastCheck: check({ ok: false, summary, problems }) });

  test("a source that passed or was never checked has none", () => {
    expect(sourceProblem(source({ lastCheck: check() }))).toBeNull();
    expect(sourceProblem(source({ lastCheck: null }))).toBeNull();
  });

  test("the summary and the problem that say the same are one raw text", () => {
    const view = sourceProblem(failing(`The MCP server did not initialize: ${SAMPLES.cloudflare}`, [SAMPLES.cloudflare]));
    expect(view?.kind).toBe("setup");
    expect(view?.message).toBe("Needs setup: CLOUDFLARE_API_TOKEN");
    expect(view?.raw).toHaveLength(1);
  });

  test("a generic summary does not stop the problems from deciding the kind", () => {
    expect(sourceProblem(failing("Check failed", [SAMPLES.vercel]))?.kind).toBe("setup");
  });

  test("a setup problem next to a real error is an error, led by the real one", () => {
    const view = sourceProblem(failing("Check failed", [SAMPLES.vercel, "Request failed with status 500."]));
    expect(view?.kind).toBe("error");
    expect(view?.message).toBe("Service error (500)");
  });

  test("health problems count like check problems", () => {
    const health = { ok: false, checkedAt: "2026-11-18T12:00:00Z", credential: { state: "valid" as const, expiresAt: null }, coverage: { from: null, to: null }, latestDataAt: null, details: {}, problems: [SAMPLES.github] };
    expect(sourceProblem(source({ state: "degraded", lastCheck: check({ ok: false, summary: "Check failed", problems: [], health }) }))?.kind).toBe("setup");
  });

  test("with no problems the summary decides", () => {
    expect(sourceProblem(failing(SAMPLES.tiktok, []))?.kind).toBe("setup");
    expect(sourceProblem(failing("Not configured yet", []))).toMatchObject({ kind: "error", message: "Unexpected error", raw: ["Not configured yet"] });
  });

  test("a failed check with nothing written says so", () => {
    expect(sourceProblem(failing("", []))).toEqual({ kind: "error", message: "Unexpected error", raw: [] });
  });
});

describe("how the UI counts a source", () => {
  const setupSource = (overrides: Parameters<typeof source>[0] = {}) => source({ id: "set", name: "Needs key", state: "degraded", lastCheck: check({ ok: false, summary: SAMPLES.vercel, problems: [SAMPLES.vercel] }), ...overrides });
  const brokenSource = () => source({ id: "bad", name: "Broken", state: "degraded", lastCheck: check({ ok: false, summary: "Boom.", problems: ["Boom."] }) });

  test("a degraded source whose problems are all setup counts as waiting, any other degraded one needs attention", () => {
    expect(sourceBucket(setupSource())).toBe("waiting");
    expect(sourceBucket(brokenSource())).toBe("attention");
    expect(sourceBucket(source({ state: "degraded", lastCheck: null }))).toBe("attention");
  });

  test("other states keep the server's reading", () => {
    expect(sourceBucket(source({ state: "ready" }))).toBe("ready");
    expect(sourceBucket(source({ state: "not-configured" }))).toBe("waiting");
    expect(sourceBucket(source({ state: "credential-expired", lastCheck: check({ ok: false, summary: SAMPLES.vercel, problems: [SAMPLES.vercel] }) }))).toBe("attention");
  });

  test("the summary and the filters follow that reading", () => {
    const all = [source({ id: "ok" }), setupSource(), brokenSource(), source({ id: "gone", state: "degraded", archivedAt: 1 })];
    expect(summarizeSources(all)).toMatchObject({ ready: 1, attention: 1, waiting: 1 });
    expect(filterSources(all, "waiting").map((item) => item.id)).toEqual(["set"]);
    expect(filterSources(all, "attention").map((item) => item.id)).toEqual(["bad", "gone"]);
  });

  test("the chip says Needs setup for a setup-only source and keeps the server label otherwise", () => {
    expect(sourceStateView(setupSource())).toEqual({ label: "Needs setup", tone: "pend", setup: true });
    expect(sourceStateView(brokenSource())).toEqual({ label: "Needs attention", tone: "hold", setup: false });
    expect(sourceStateView(source({ state: "ready" }))).toEqual({ label: "Ready", tone: "go", setup: false });
  });
});

describe("the reason a collection failed", () => {
  test("the last collection error reads as one template message", () => {
    expect(failureReason("Request timed out after 30000ms")).toBe("Timed out");
    expect(failureReason("  HTTP 503 from upstream  ")).toBe("Service error (503)");
  });

  test("no error text gives no reason", () => {
    expect(failureReason(null)).toBeNull();
    expect(failureReason("   ")).toBeNull();
  });

  test("the overview reason is read only after the collection failed prefix", () => {
    expect(overviewFailureReason("Last collection failed: Request timed out")).toBe("Timed out");
    expect(overviewFailureReason("Last collection failed")).toBeNull();
    expect(overviewFailureReason("Source needs attention: Request timed out")).toBeNull();
    expect(overviewFailureReason(null)).toBeNull();
  });
});

describe("checkVerdict", () => {
  test("a passing check that proved the connection is Passed", () => {
    expect(checkVerdict(check({ ok: true, connectionChecked: true }))).toEqual({ label: "Passed", tone: "go" });
  });

  test("a passing check that only started the server is neutral and says the connection was not checked", () => {
    expect(checkVerdict(check({ ok: true, connectionChecked: false }))).toEqual({ label: NOT_VERIFIED_LABEL, tone: "muted" });
    expect(NOT_VERIFIED_LABEL).toBe("Started, connection not checked");
  });

  test("a failing check is Failed whatever it checked", () => {
    expect(checkVerdict(check({ ok: false, connectionChecked: false }))).toEqual({ label: "Failed", tone: "hold" });
    expect(checkVerdict(check({ ok: false, connectionChecked: true }))).toEqual({ label: "Failed", tone: "hold" });
  });

  test("an answer from an older Hub without the field still reads Passed", () => {
    const legacy = { ...check({ ok: true }), connectionChecked: undefined } as unknown as Parameters<typeof checkVerdict>[0];
    expect(checkVerdict(legacy).label).toBe("Passed");
  });
});
