import { describe, expect, test } from "vitest";
import { sourceBucket, sourceStateView, summarizeSources, filterSources } from "./operations-model";
import { dedupeTexts, PROBLEM_MESSAGE_MAX, sourceProblem, summarizeSourceProblem } from "./operations-problems";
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
    ["Google Analytics", SAMPLES.ga4, "Needs setup: GA4_PROPERTIES"],
    ["Instagram", SAMPLES.instagram, "Needs setup: INSTAGRAM_RETROTRACK_TOKEN"],
    ["Microsoft Clarity", SAMPLES.clarity, "Needs setup: CLARITY_RETROTRACK_TOKEN, CLARITY_IMAGINARIA_TOKEN"],
    ["Search Console", SAMPLES.searchConsole, "Needs setup: service account file"],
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

  test("a missing token or environment variable is setup", () => {
    expect(summarizeSourceProblem("The MCP server did not initialize: Missing API token for the account").kind).toBe("setup");
    expect(summarizeSourceProblem("Environment variables missing: A_KEY").message).toBe("Needs setup: A_KEY");
    expect(summarizeSourceProblem("The environment variable(s) are not set").kind).toBe("setup");
  });

  test("a file that does not exist counts only when it is a credentials or env file", () => {
    expect(summarizeSourceProblem("ENOENT: no such file or directory, open 'C:/work/.env'")).toEqual({ kind: "setup", message: "Needs setup" });
    expect(summarizeSourceProblem("Cannot read the env file (ENOENT)")).toEqual({ kind: "setup", message: "Needs setup: env file" });
    expect(summarizeSourceProblem("ENOENT: no such file or directory, open 'C:/work/report.csv'").kind).toBe("error");
  });
});

describe("any other problem is an error with its first sentence only", () => {
  test("stack frames, file paths, repeats and the Node version are stripped", () => {
    const text = `MCP server exited (code 1): file:///C:/x/server.js:12 throw new Error("Request failed with status 500"); ^ Error: Request failed with status 500. Retry later. ${frames("x")}`;
    expect(summarizeSourceProblem(text)).toEqual({ kind: "error", message: "Request failed with status 500." });
  });

  test("a plain message is kept and only its first sentence is shown", () => {
    expect(summarizeSourceProblem("Request failed with status 401. Check the token and try again.")).toEqual({ kind: "error", message: "Request failed with status 401." });
    expect(summarizeSourceProblem("The server answered slowly")).toEqual({ kind: "error", message: "The server answered slowly" });
  });

  test("a sentence repeated back to back is shown once", () => {
    expect(summarizeSourceProblem("Connection refused Connection refused").message).toBe("Connection refused");
  });

  test("the text after a caret error label is the message, whatever the error class", () => {
    expect(summarizeSourceProblem("boom ^ TypeError: Cannot read properties of undefined at run (node:internal/x:1:1)").message).toBe("Cannot read properties of undefined");
  });

  test("a path inside the message is replaced and the sentence is kept", () => {
    expect(summarizeSourceProblem("Failed to start file:///C:/x/server.js because of a bad option").message).toBe("Failed to start [path] because of a bad option");
  });

  test("drive paths after a quote or a parenthesis are replaced", () => {
    expect(summarizeSourceProblem("Error: Cannot find module 'C:\\Users\\vbss\\x.js'").message).toBe("Cannot find module '[path]'");
    expect(summarizeSourceProblem("ENOENT: no such file or directory, open 'C:\\Users\\vbss\\.config\\settings.json'").message).toBe("ENOENT: no such file or directory, open '[path]'");
    expect(summarizeSourceProblem('EACCES: permission denied, open "C:\\Users\\vbss\\data.db"').message).toBe('EACCES: permission denied, open "[path]"');
    expect(summarizeSourceProblem("Error: failed (C:\\Users\\vbss\\a.js)").message).toBe("failed ([path])");
    expect(summarizeSourceProblem("Cannot open 'C:\\My Docs\\Some File.txt' now").message).toBe("Cannot open '[path]' now");
  });

  test("an unquoted path keeps the words around it, including spaces inside a Windows path", () => {
    expect(summarizeSourceProblem("Error: spawn C:\\Program Files\\nodejs\\node.exe ENOENT").message).toBe("spawn [path] ENOENT");
    expect(summarizeSourceProblem("Request failed see C:/Users/vbss/log.txt for more").message).toBe("Request failed see [path] for more");
    expect(summarizeSourceProblem("Cannot write C:\\Users\\vbss\\out.json:12:3 today").message).toBe("Cannot write [path] today");
    expect(summarizeSourceProblem("Saved to C:\\Users\\vbss\\out.json.").message).toBe("Saved to [path].");
  });

  test("UNC paths and POSIX absolute paths are replaced, quoted or not", () => {
    expect(summarizeSourceProblem("Cannot read \\\\server\\share\\data\\file.csv now").message).toBe("Cannot read [path] now");
    expect(summarizeSourceProblem("Cannot find module '/opt/app/dist/x.js'").message).toBe("Cannot find module '[path]'");
    expect(summarizeSourceProblem("Cannot read /opt/app/dist/x.js (EACCES)").message).toBe("Cannot read [path] (EACCES)");
    expect(summarizeSourceProblem("Cannot read (/var/log/app.log)").message).toBe("Cannot read ([path])");
  });

  test("a single segment, a ratio and a URL path are not paths", () => {
    expect(summarizeSourceProblem("Use /health to check and/or retry").message).toBe("Use /health to check and/or retry");
    expect(summarizeSourceProblem("Request to https://api.example.com/v1/users failed").message).toBe("Request to https://api.example.com/v1/users failed");
  });

  test("file URLs are replaced and credentials are removed from URLs", () => {
    expect(summarizeSourceProblem("Cannot load file:///C:/x/y.js:12 first").message).toBe("Cannot load [path] first");
    expect(summarizeSourceProblem("Request to https://user:secret@api.example.com failed").message).toBe("Request to https://api.example.com failed");
    expect(summarizeSourceProblem("Request to postgres://u:p@db.local:5432/app failed").message).toBe("Request to postgres://db.local:5432/app failed");
  });

  test("a Require stack is cut and a module path before it is replaced", () => {
    const text = "Error: Cannot find module 'C:\\Users\\vbss\\x.js'\nRequire stack:\n- C:\\Users\\vbss\\y.js\n- C:\\Users\\vbss\\z.js";
    expect(summarizeSourceProblem(text).message).toBe("Cannot find module '[path]'");
  });

  test("a quote left open at the end is dropped and a balanced one is kept", () => {
    expect(summarizeSourceProblem('Request failed with "status 500"').message).toBe('Request failed with "status 500"');
    expect(summarizeSourceProblem('Request failed with 500"').message).toBe("Request failed with 500");
  });

  test("a module-not-found message loses its imported from clause", () => {
    expect(summarizeSourceProblem("^ Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x' imported from /srv/app/main.js").message).toBe("Cannot find package 'x'");
  });

  test("a network error loses its Node frame", () => {
    expect(summarizeSourceProblem("^ Error: connect ECONNREFUSED 127.0.0.1:443 at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1595:16)").message).toBe("connect ECONNREFUSED 127.0.0.1:443");
  });

  test("frames such as new Promise and a bare drive path are cut", () => {
    expect(summarizeSourceProblem("^ Error: boom at new Promise (<anonymous>) at C:/x/y.js:1:1").message).toBe("boom");
    expect(summarizeSourceProblem("^ Error: boom at C:/x/y.js:1:1").message).toBe("boom");
    expect(summarizeSourceProblem("^ Error: boom at /srv/app/y.js:1:1").message).toBe("boom");
    expect(summarizeSourceProblem("^ Error: boom at async Object.run (<anonymous>)").message).toBe("boom");
  });

  test("a labelled error code, the path it came from and quoted code lines are dropped", () => {
    const text = [
      "node:internal/modules/esm/resolve:873",
      "^ Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x' imported from C:\\Users\\a\\b.js",
      "    at packageResolve (node:internal/modules/esm/resolve:873:9)",
      "node:internal/process/esm_loader:40",
      '    internalBinding("errors").triggerUncaughtException(',
    ].join("\n");
    expect(summarizeSourceProblem(text).message).toBe("Cannot find package 'x'");
  });

  test("code quoted in the message is cut", () => {
    expect(summarizeSourceProblem('Bad config throw new Error("x") more').message).toBe("Bad config");
    expect(summarizeSourceProblem('Bad config internalBinding("errors").fail( more').message).toBe("Bad config");
  });

  test("the Node version line is dropped", () => {
    expect(summarizeSourceProblem("Request failed Node.js v24.22.1").message).toBe("Request failed");
  });

  test("a runtime 401 about a missing or invalid token is an error, not setup", () => {
    const text = "GitHub API request failed: Bad credentials (401). Missing or invalid token in request";
    expect(summarizeSourceProblem(text)).toEqual({ kind: "error", message: "GitHub API request failed: Bad credentials (401)." });
  });

  test("a missing token is setup only when the server failed to start", () => {
    expect(summarizeSourceProblem("The MCP server did not initialize: Missing API token").kind).toBe("setup");
    expect(summarizeSourceProblem("MCP server exited (code 1): Missing API token").kind).toBe("setup");
    expect(summarizeSourceProblem("Missing API token").kind).toBe("error");
  });

  test("a long message is cut at 200 characters with an ellipsis", () => {
    const message = summarizeSourceProblem(`Something broke ${"very ".repeat(80)}badly`).message;
    expect(message).toHaveLength(PROBLEM_MESSAGE_MAX);
    expect(message.endsWith("...")).toBe(true);
  });

  test("an empty text has nothing to report", () => {
    expect(summarizeSourceProblem("   ")).toEqual({ kind: "error", message: "No details reported." });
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
    expect(view?.message).toBe("Request failed with status 500.");
  });

  test("health problems count like check problems", () => {
    const health = { ok: false, checkedAt: "2026-11-18T12:00:00Z", credential: { state: "valid" as const, expiresAt: null }, coverage: { from: null, to: null }, latestDataAt: null, details: {}, problems: [SAMPLES.github] };
    expect(sourceProblem(source({ state: "degraded", lastCheck: check({ ok: false, summary: "Check failed", problems: [], health }) }))?.kind).toBe("setup");
  });

  test("with no problems the summary decides", () => {
    expect(sourceProblem(failing(SAMPLES.tiktok, []))?.kind).toBe("setup");
    expect(sourceProblem(failing("Not configured yet", []))).toMatchObject({ kind: "error", message: "Not configured yet", raw: ["Not configured yet"] });
  });

  test("a failed check with nothing written says so", () => {
    expect(sourceProblem(failing("", []))).toEqual({ kind: "error", message: "No details reported.", raw: [] });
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
