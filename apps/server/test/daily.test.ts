import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { makeSandbox, startServer, waitFor, type RunningServer, type Sandbox } from "./helpers.js";
import type { DelegationSettings } from "../src/delegation-types.js";

const dataDir = mkdtempSync(join(tmpdir(), "cch-daily-store-"));
process.env.HUB_DATA_DIR = dataDir;
delete process.env.HUB_RESOURCE_DIR;
delete process.env.HUB_WORKSPACES_ROOT;
delete process.env.HUB_EDITOR;
delete process.env.HUB_SECOND_BRAIN;

type Store = typeof import("../src/delegation-store.js");
type Daily = typeof import("../src/daily.js");
type Sse = typeof import("../src/sse.js");
let store: Store;
let daily: Daily;
let sse: Sse;

before(async () => {
  store = await import("../src/delegation-store.js");
  daily = await import("../src/daily.js");
  sse = await import("../src/sse.js");
});

const defaultDaily: DelegationSettings["daily"] = {
  dir: null,
  template: null,
  prompt: null,
  runner: "claude",
  headings: { focus: "Focus", meetings: "Meetings", sessions: "Sessions" },
  closedKey: "closed",
  wikilinks: false,
  projectOrder: [],
};

function fixtureSettings(root: string, overrides: Partial<DelegationSettings> = {}): DelegationSettings {
  return {
    workspacesRoot: null,
    editorCommand: "code",
    secondBrainRoot: root,
    autonomy: "full",
    ownerName: "tester",
    runTimeoutMinutes: 60,
    features: { daily: true, trail: false, usage: false, limits: false, tasks: false, flow: false, delegated: false, workspaces: false, reports: false, share: false, widget: false, operations: false, meetings: false },
    tasks: { root: null, section: "Open loops", prefixes: { blocked: ["BLOCK", "BLOCKED"], hold: ["HOLD"], archived: ["ARCHIVED"] }, separator: " - ", exclude: ["_*"], pickerHide: [], workspaceKey: "workspace", parentKey: "parent", delegatePrompt: null, markDoingOnDelegate: true, reasonSeparator: " - ", doneSection: "", doneStamp: " ✅ {{date}}", priorityTag: "p", priorityLevels: 4 },
    daily: defaultDaily,
    trail: { dir: null, detail: "light", model: "haiku", prompt: null, hubEvents: true },
    widget: { edge: "right", rings: { claude: false, codex: false }, panel: "sessions", autostart: true },
    limits: { claude: false, codex: false, codexLive: false, refreshMinutes: 5 },
    usage: { days: 7 },
    approvals: { claudeWindowSec: 300, codexWindowSec: 20 },
    memory: { historyIndex: true, handoffWorkspaces: [], summaryHeading: "Day summary" },
    ...overrides,
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const REFERENCE_DIARY = `---
type: diario
created: 2026-09-14
updated: 2026-09-14
tags: [diario]
---

# 2026-09-14

> **Briefing (do trail de 11→14/09):**
>
> **Últimos dias (o que andou):**
>
> - **11/09 (Job):** Acme resource-limits em prod + rollout 100% (dev/qa/prd), OOMKill qa resolvido, 9 zumbis no \`default\` limpos (a1b2c3d), TLS DH1024 paliativo na feedback-api; Globex console 1.6.3/1.6.4 (reset-on-load + dedup), Bot reply de annotation (11/13) + batch IQ 92.6%; Platform fix de evidence (e4f5a6b7).
> - **12–13/09 (VBSS, fim de semana):** faxina de disco (~44 GB liberados, nexus removido, \`.aws/.azure/.kube\` migrados pros workspaces), CC Hub build #75 (worktree/claim/portas/ngrok/Codex), **sideapp** entregue via foreman (server Express + web React, 317 testes verdes, mock Hooli) — falta E2E com \`.env\` real.
> - **14/09 (manhã):** AWS Globex acessível via profile \`globex-bedrock\` (isolado no workspace).
>
> **Aberto que importa:**
>
> - Acme — **contagens do Alex (13/09):** 57 KBs veiados, 227 ECRs, Inference Profiles por IA provisionada → revisar
> - Acme — GeoServer **prod** (config/check) + feedbacks do Sam; app-path editável prd rollout ainda não confirmado
> - Globex — Nova: annotation da Kim + batch IQ 134 (não tocada desde 08/09)
> - Umbrella — acesso ao **banco ERP** do cliente novo (jump RDP, credencial pendente Drew)
> - sideapp — E2E com \`.env\` real (mock Hooli já validado)
>
> **Reuniões:** 09:30 Today (Alex) · 10:00 Dra. Morgan — subir assistente na Meta (Lee).
>
> **Teams:** Alex (ACME-PLATFORM, 13/09): "revisar 57 kb veiados na plataforma", "227 ecr", "inference profiles criados para cada ia provisionada".
>
> **Board:** 0 cards teus, nada travado. **Inbox:** 10. **Revisão:** 52 dias sem weekly-review — roda hoje?

## Foco de hoje

- [x] [[Acme]] - Config/Check GeoServer Produção + ajustes feedbacks do Sam
  - Aguardar devolutiva se é necessário mais updates
  - Entender o erro de rede que comprometeu a resolução de secrets pros deployments
    - IPs internos pinados, durante uma rotação a VM do gitlab parou de resolver os ips de plataforma, sem conseguir resolver secrets e sem dar o callback de deploy concluído
- [x] [[acme|Acme]] - Analisar contagens de recursos: 57 KBs, 227 ECRs e Inference Profiles
  - [ ] Migração e limpeza de projetos que não utilizam IA/KB, migrando pro on-demmand e removendo AI/Vision/KB - **Continuar amanhã**
- [x] [[acme|Acme]] - Excluir apps ACME Vendorly/PAM - Portal de Agendamentos
- [x] [[acme|Acme]] - Call de Suporte Jordan/Taylor sobre integração de um backend em projetos com front-ends existentes
- [x] [[acme|Acme]] - View de secrets para membros, read-only sem o valor
- [x] [[acme|Acme]] - Descer permissão de import de grupos Entra de admin para operador
- [x] [[acme|Acme]] - Cobrar Chris ACME usuários Robin/Casey
  - Sinalizou que já tinah pedido, que ia ver, mas não retornou sobre o assunto

- [x] [[globex|Globex]] - Diagnóstico de erro Cadastro Incorporado - Pat Morgan
  - Sem conclusões definitivas sobre o erro, a suposição é que o número do WhatsApp possa estar atrelado a um WABA de terceiros sem acesso do cliente.
- [x] [[globex|Globex]] - Check de exports XLSX + número de usuários por assistente
  - Report/Tokens/Assistant Tokens alinhados com valores corretos
- [x] [[globex|Globex]] - Check de custos AWS × valor registrado no Console
  - Valores corretos, melhorias de cache performance para AWS pra tentar minimizar os custos
- [x] [[globex|Globex]] - Implementação de echoes do cadastro incorporado em coexistence
  - Console/Inbox renderiza mensagens enviadas direto do app do WhatsApp com badge de app e acionando IH

- [x] [[clientes|Globex]] - Analisar/Implementar Fit Co / Rocket Gym
  - Seguir com inicio da implementação amanhã

- [ ] [[initech|Initech]] - Evoluir auth da aplicação analisando Docs

## Reuniões

- 09:30 - Today (Alex)
- 10:00 - Dra. Morgan — subir a assistente na Meta (Lee)

## Capturas do dia

-

## Promovido (keeper)

-

## Sessões

-
`;

describe("daily settings", () => {
  it("defaults features.daily off and merges nested daily patches", () => {
    const defaults = store.getSettings();
    assert.deepEqual(defaults.features, { daily: false, trail: false, usage: false, limits: false, tasks: false, flow: false, delegated: false, workspaces: false, reports: false, share: false, widget: false, operations: false, meetings: false });
    assert.deepEqual(defaults.daily, defaultDaily);

    const afterFeature = store.updateSettings({ features: { daily: true } });
    assert.equal(afterFeature.features.daily, true);
    assert.deepEqual(afterFeature.daily, defaultDaily);

    const afterPrompt = store.updateSettings({ daily: { prompt: "custom prompt" } });
    assert.equal(afterPrompt.daily.prompt, "custom prompt");
    assert.equal(afterPrompt.features.daily, true);
    assert.equal(afterPrompt.daily.dir, null);

    const afterRest = store.updateSettings({ daily: { runner: "codex", dir: "diario2" } });
    assert.equal(afterRest.daily.runner, "codex");
    assert.equal(afterRest.daily.dir, "diario2");
    assert.equal(afterRest.daily.prompt, "custom prompt");
  });

  it("merges headings, closedKey and wikilinks individually and defaults old rows", () => {
    const before = store.updateSettings({ daily: { headings: { focus: "Foco de hoje" } } });
    assert.equal(before.daily.headings.focus, "Foco de hoje");
    assert.equal(before.daily.headings.meetings, "Meetings");
    assert.equal(before.daily.headings.sessions, "Sessions");
    assert.equal(before.daily.closedKey, "closed");
    assert.equal(before.daily.wikilinks, false);

    const after = store.updateSettings({ daily: { headings: { meetings: "Reuniões" }, closedKey: "fechado", wikilinks: true } });
    assert.equal(after.daily.headings.focus, "Foco de hoje");
    assert.equal(after.daily.headings.meetings, "Reuniões");
    assert.equal(after.daily.closedKey, "fechado");
    assert.equal(after.daily.wikilinks, true);
  });
});

describe("dailyFile resolution", () => {
  const root = mkdtempSync(join(tmpdir(), "cch-daily-file-"));

  before(() => {
    mkdirSync(join(root, "daily", "2026-08"), { recursive: true });
    writeFileSync(join(root, "daily", "2026-08", "2026-08-27.md"), "# archived");
    writeFileSync(join(root, "daily", "2026-09-15.md"), "# today");
  });

  after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it("resolves an existing root-level diary", () => {
    assert.equal(daily.dailyFile(fixtureSettings(root), "2026-09-15"), join(root, "daily", "2026-09-15.md"));
  });

  it("resolves an archived diary through the recursive lookup", () => {
    assert.equal(daily.dailyFile(fixtureSettings(root), "2026-08-27"), join(root, "daily", "2026-08", "2026-08-27.md"));
  });

  it("falls back to the daily dir for a date with no diary yet", () => {
    assert.equal(daily.dailyFile(fixtureSettings(root), "2026-09-20"), join(root, "daily", "2026-09-20.md"));
  });

  it("honors a custom daily.dir, relative to root", () => {
    const settings = fixtureSettings(root, { daily: { ...defaultDaily, dir: "custom-daily" } });
    assert.equal(daily.dailyFile(settings, "2026-09-20"), join(root, "custom-daily", "2026-09-20.md"));
  });

  it("resolves an archived diary nested one level under a non-month-named subfolder", () => {
    mkdirSync(join(root, "daily", "misc"), { recursive: true });
    writeFileSync(join(root, "daily", "misc", "2026-07-04.md"), "# nested");
    assert.equal(daily.dailyFile(fixtureSettings(root), "2026-07-04"), join(root, "daily", "misc", "2026-07-04.md"));
  });

  it("resolves the template path with the built-in fallback", () => {
    assert.equal(daily.dailyTemplatePath(fixtureSettings(root)), null);
    mkdirSync(join(root, "_templates"), { recursive: true });
    writeFileSync(join(root, "_templates", "daily.md"), "# {{date}}");
    assert.equal(daily.dailyTemplatePath(fixtureSettings(root)), join(root, "_templates", "daily.md"));
  });
});

describe("custom daily.dir (journal) resolution", () => {
  const root = mkdtempSync(join(tmpdir(), "cch-daily-journal-"));
  const settings = fixtureSettings(root, { daily: { ...defaultDaily, dir: "journal" } });

  before(() => {
    mkdirSync(join(root, "journal", "2026-08"), { recursive: true });
    writeFileSync(join(root, "journal", "2026-08", "2026-08-30.md"), "# archived in journal");
    writeFileSync(join(root, "journal", "2026-09-01.md"), "# journal today");
  });

  after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it("reads an existing diary from inside journal/", () => {
    assert.equal(daily.dailyFile(settings, "2026-09-01"), join(root, "journal", "2026-09-01.md"));
    const read = daily.readDaily(settings, "2026-09-01");
    assert.equal(read.exists, true);
    assert.equal(read.content, "# journal today");
  });

  it("resolves an archived diary nested one level inside journal/", () => {
    assert.equal(daily.dailyFile(settings, "2026-08-30"), join(root, "journal", "2026-08", "2026-08-30.md"));
  });

  it("lists dates scanning journal/ and its immediate subfolders", () => {
    assert.deepEqual(daily.listDiaryDates(settings), ["2026-09-01", "2026-08-30"]);
  });

  it("finds yesterday inside journal/", () => {
    assert.equal(daily.findYesterday(settings, "2026-09-15"), "2026-09-01");
  });
});

describe("template and prompt rendering", () => {
  it("renders {{date}} in the built-in template", () => {
    const rendered = daily.renderTemplate(daily.BUILT_IN_TEMPLATE, "2026-09-15");
    assert.match(rendered, /created: 2026-09-15/);
    assert.match(rendered, /# 2026-09-15/);
    assert.doesNotMatch(rendered, /\{\{date\}\}/);
  });

  it("renders every placeholder of the default prompt", () => {
    const rendered = daily.renderDailyPrompt(daily.DEFAULT_DAILY_PROMPT, {
      date: "2026-09-15",
      file: "/vault/daily/2026-09-15.md",
      root: "/vault",
      template: "none",
      focus: "ship the daily tab",
      sessions: "- task a · claude-code · /repo",
      yesterday: "2026-09-14",
    });
    assert.doesNotMatch(rendered, /\{\{/);
    assert.match(rendered, /2026-09-15/);
    assert.match(rendered, /2026-09-14/);
    assert.match(rendered, /ship the daily tab/);
  });

  it("tells the default prompt that [-] items are in progress and carried keeping [-]", () => {
    assert.match(daily.DEFAULT_DAILY_PROMPT, /- \[-\]/);
    assert.match(daily.DEFAULT_DAILY_PROMPT, /in progress/);
  });

  it("finds the most recent diary before a date through the recursive lookup", () => {
    const root = mkdtempSync(join(tmpdir(), "cch-daily-yday-"));
    mkdirSync(join(root, "daily", "2026-08"), { recursive: true });
    writeFileSync(join(root, "daily", "2026-08", "2026-08-30.md"), "#");
    writeFileSync(join(root, "daily", "2026-09-01.md"), "#");
    const settings = fixtureSettings(root);
    assert.equal(daily.findYesterday(settings, "2026-09-15"), "2026-09-01");
    assert.equal(daily.findYesterday(settings, "2026-08-31"), "2026-08-30");
    assert.equal(daily.findYesterday(settings, "2020-01-01"), null);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
});

describe("parseTaskLines", () => {
  it("finds every checkbox item at any depth in the reference diary", () => {
    const tasks = daily.parseTaskLines(REFERENCE_DIARY);
    assert.equal(tasks.length, 14);
    assert.equal(tasks.filter((task) => task.depth === 0).length, 13);
  });

  it("reports depth and raw checkbox-stripped text for a top-level and a nested item", () => {
    const tasks = daily.parseTaskLines(REFERENCE_DIARY);
    const top = tasks.find((task) => task.line === 33)!;
    assert.equal(top.depth, 0);
    assert.equal(top.checked, true);
    assert.equal(top.text, "[[Acme]] - Config/Check GeoServer Produção + ajustes feedbacks do Sam");
    assert.equal(top.raw, "- [x] [[Acme]] - Config/Check GeoServer Produção + ajustes feedbacks do Sam");

    const nested = tasks.find((task) => task.line === 38)!;
    assert.equal(nested.depth, 1);
    assert.equal(nested.checked, false);
    assert.equal(nested.text, "Migração e limpeza de projetos que não utilizam IA/KB, migrando pro on-demmand e removendo AI/Vision/KB - **Continuar amanhã**");
  });

  it("treats tabs as 4 spaces and 2 spaces as one depth level", () => {
    const tasks = daily.parseTaskLines("- [ ] top\n  - [ ] two spaces\n\t- [ ] one tab\n\t\t- [ ] two tabs");
    assert.deepEqual(
      tasks.map((task) => task.depth),
      [0, 1, 2, 4],
    );
  });
});

describe("parseTaskLines in-progress state", () => {
  it("matches [-] lines as doing and keeps checked equal to state done", () => {
    const tasks = daily.parseTaskLines("- [ ] todo\n- [-] doing\n- [x] done\n- [X] done upper\n  - [-] nested doing");
    assert.deepEqual(
      tasks.map((task) => task.state),
      ["todo", "doing", "done", "done", "doing"],
    );
    assert.deepEqual(
      tasks.map((task) => task.checked),
      [false, false, true, true, false],
    );
    assert.equal(tasks[1]!.text, "doing");
    assert.equal(tasks[1]!.raw, "- [-] doing");
    assert.equal(tasks[4]!.depth, 1);
  });

  it("does not treat other bracket contents as tasks", () => {
    assert.equal(daily.parseTaskLines("- [~] nope\n- [--] nope\n- [] nope").length, 0);
  });
});

describe("taskBlock", () => {
  it("returns a task with nested sub-bullets, stopping at the next depth-0 sibling", () => {
    const block = daily.taskBlock(REFERENCE_DIARY, 33);
    assert.equal(
      block,
      "- [x] [[Acme]] - Config/Check GeoServer Produção + ajustes feedbacks do Sam\n" +
        "  - Aguardar devolutiva se é necessário mais updates\n" +
        "  - Entender o erro de rede que comprometeu a resolução de secrets pros deployments\n" +
        "    - IPs internos pinados, durante uma rotação a VM do gitlab parou de resolver os ips de plataforma, sem conseguir resolver secrets e sem dar o callback de deploy concluído",
    );
  });

  it("stops before a blank line followed by the next sibling, dropping trailing blanks", () => {
    const block = daily.taskBlock(REFERENCE_DIARY, 43);
    assert.equal(
      block,
      "- [x] [[acme|Acme]] - Cobrar Chris ACME usuários Robin/Casey\n" +
        "  - Sinalizou que já tinah pedido, que ia ver, mas não retornou sobre o assunto",
    );
  });

  it("returns just the line for a task with no nested content", () => {
    const block = daily.taskBlock(REFERENCE_DIARY, 39);
    assert.equal(block, "- [x] [[acme|Acme]] - Excluir apps ACME Vendorly/PAM - Portal de Agendamentos");
  });
});

describe("setTaskChecked", () => {
  it("flips only the target line and keeps everything else, LF", () => {
    const source = "- [ ] a\n- [ ] b\n- [ ] c";
    const next = daily.setTaskChecked(source, 1, true);
    assert.equal(next, "- [ ] a\n- [x] b\n- [ ] c");
  });

  it("preserves CRLF line endings elsewhere in the file", () => {
    const source = "# title\r\n- [ ] a\r\n- [ ] b\r\n- [ ] c";
    const next = daily.setTaskChecked(source, 3, true);
    assert.equal(next, "# title\r\n- [ ] a\r\n- [ ] b\r\n- [x] c");
  });

  it("leaves the source unchanged for an out-of-range index", () => {
    const source = "- [ ] a\n- [ ] b";
    assert.equal(daily.setTaskChecked(source, 9, true), source);
  });

  it("turns [-] into [x] when checking", () => {
    assert.equal(daily.setTaskChecked("- [ ] a\n- [-] b\n- [ ] c", 1, true), "- [ ] a\n- [x] b\n- [ ] c");
  });

  it("turns [x] into [ ] when unchecking and leaves [-] untouched", () => {
    assert.equal(daily.setTaskChecked("- [x] a\n- [-] b", 0, false), "- [ ] a\n- [-] b");
    assert.equal(daily.setTaskChecked("- [x] a\n- [-] b", 1, false), "- [x] a\n- [-] b");
  });

  it("preserves CRLF when checking a [-] line", () => {
    assert.equal(daily.setTaskChecked("# t\r\n- [-] a\r\n- [ ] b", 1, true), "# t\r\n- [x] a\r\n- [ ] b");
  });
});

describe("readFrontmatterKey / setFrontmatterKey", () => {
  it("reads an existing key and returns null for one that is absent", () => {
    assert.equal(daily.readFrontmatterKey(REFERENCE_DIARY, "type"), "diario");
    assert.equal(daily.readFrontmatterKey(REFERENCE_DIARY, "closed"), null);
  });

  it("adds a missing key before the closing marker and preserves the rest, LF", () => {
    const next = daily.setFrontmatterKey(REFERENCE_DIARY, "closed", "2026-09-15");
    assert.equal(daily.readFrontmatterKey(next, "closed"), "2026-09-15");
    assert.equal(daily.readFrontmatterKey(next, "type"), "diario");
    assert.match(next, /## Foco de hoje/);
    assert.match(next, /^---\ntype: diario\ncreated: 2026-09-14\nupdated: 2026-09-14\ntags: \[diario\]\nclosed: 2026-09-15\n---\n/);
  });

  it("replaces an existing key in place", () => {
    const withKey = daily.setFrontmatterKey(REFERENCE_DIARY, "type", "journal");
    assert.equal(daily.readFrontmatterKey(withKey, "type"), "journal");
  });

  it("creates the frontmatter block when absent, preserving CRLF", () => {
    const source = "# title\r\nbody";
    const next = daily.setFrontmatterKey(source, "closed", "2026-09-15");
    assert.equal(next, "---\r\nclosed: 2026-09-15\r\n---\r\n\r\n# title\r\nbody");
    assert.equal(daily.readFrontmatterKey(next, "closed"), "2026-09-15");
  });
});

const PT_DIARY_TEMPLATE =
  "---\ntype: diario\ncreated: {{date}}\nupdated: {{date}}\ntags: [diario]\n---\n\n# {{date}}\n\n" +
  "## Foco de hoje\n\n- [ ] \n\n## Reuniões\n\n-\n\n## Capturas do dia\n\n-\n\n## Promovido (keeper)\n\n-\n\n## Sessões\n\n-\n";

describe("composeDaily", () => {
  const headings: DelegationSettings["daily"]["headings"] = { focus: "Focus", meetings: "Meetings", sessions: "Sessions" };

  it("preserves every template blank line and replaces placeholders in place against the Portuguese template", () => {
    const ptHeadings: DelegationSettings["daily"]["headings"] = { focus: "Foco de hoje", meetings: "Reuniões", sessions: "Sessões" };
    const content = daily.composeDaily(
      PT_DIARY_TEMPLATE,
      {
        briefing: "line one\nline two",
        focus: [
          { project: "initech", text: "Evoluir auth" },
          { project: "Acme", text: "item" },
        ],
        meetings: ["09:30 - Today (Alex)"],
        sessions: [],
      },
      { date: "2026-09-15", headings: ptHeadings, wikilinks: true },
    );
    assert.equal(
      content,
      "---\ntype: diario\ncreated: 2026-09-15\nupdated: 2026-09-15\ntags: [diario]\n---\n\n" +
        "# 2026-09-15\n\n> **Briefing:**\n>\n> line one\n> line two\n\n" +
        "## Foco de hoje\n\n- [ ] [[initech]] - Evoluir auth\n\n- [ ] [[Acme]] - item\n\n" +
        "## Reuniões\n\n- 09:30 - Today (Alex)\n\n" +
        "## Capturas do dia\n\n-\n\n## Promovido (keeper)\n\n-\n\n## Sessões\n\n-\n",
    );
  });

  it("keeps a single '-' placeholder for sessions, never duplicating it, when there are no sessions", () => {
    const ptHeadings: DelegationSettings["daily"]["headings"] = { focus: "Foco de hoje", meetings: "Reuniões", sessions: "Sessões" };
    const content = daily.composeDaily(
      PT_DIARY_TEMPLATE,
      { focus: [{ project: null, text: "x" }], meetings: [], sessions: [] },
      { date: "2026-09-15", headings: ptHeadings, wikilinks: false },
    );
    assert.match(content, /## Sessões\n\n-\n$/);
    assert.doesNotMatch(content, /## Sessões\n\n-\n\n-/);
  });

  it("renders focus, meetings and sessions into the built-in template", () => {
    const content = daily.composeDaily(
      daily.BUILT_IN_TEMPLATE,
      {
        focus: [{ project: "acme", text: "ship the daily tab" }],
        meetings: ["09:30 Today (Alex)"],
        sessions: [{ sessionId: "s1", title: "task a", client: "claude-code", cwd: "/repo", status: "ended", startedAt: 0, updatedAt: 0 }],
      },
      { date: "2026-09-15", headings, wikilinks: false },
    );
    assert.match(content, /# 2026-09-15/);
    assert.match(content, /## Focus\n- \[ \] acme - ship the daily tab/);
    assert.match(content, /## Meetings\n- 09:30 Today \(Alex\)/);
    assert.match(content, /## Sessions\n- task a · claude-code/);
  });

  it("wraps project labels as wikilinks when enabled, and omits them entirely when null", () => {
    const withWikilinks = daily.composeDaily(
      daily.BUILT_IN_TEMPLATE,
      { focus: [{ project: "acme", text: "item a" }], meetings: [], sessions: [] },
      { date: "2026-09-15", headings, wikilinks: true },
    );
    assert.match(withWikilinks, /- \[ \] \[\[acme\]\] - item a/);

    const withoutProject = daily.composeDaily(
      daily.BUILT_IN_TEMPLATE,
      { focus: [{ project: null, text: "item b" }], meetings: [], sessions: [] },
      { date: "2026-09-15", headings, wikilinks: true },
    );
    assert.match(withoutProject, /## Focus\n- \[ \] item b/);
  });

  it("keeps the placeholders when meetings and sessions are empty", () => {
    const content = daily.composeDaily(
      daily.BUILT_IN_TEMPLATE,
      { focus: [{ project: null, text: "solo item" }], meetings: [], sessions: [] },
      { date: "2026-09-15", headings, wikilinks: false },
    );
    assert.match(content, /## Meetings\n-\n/);
    assert.match(content, /## Sessions\n-\n/);
  });

  it("groups consecutive focus items by project with a blank line between groups", () => {
    const content = daily.composeDaily(
      daily.BUILT_IN_TEMPLATE,
      {
        focus: [
          { project: "acme", text: "item a" },
          { project: "acme", text: "item b" },
          { project: "globex", text: "item c" },
        ],
        meetings: [],
        sessions: [],
      },
      { date: "2026-09-15", headings, wikilinks: false },
    );
    assert.match(
      content,
      /## Focus\n- \[ \] acme - item a\n- \[ \] acme - item b\n\n- \[ \] globex - item c/,
    );
  });

  it("uses a carry-over block verbatim, forcing the checkbox open", () => {
    const block = daily.taskBlock(REFERENCE_DIARY, 33);
    const content = daily.composeDaily(
      daily.BUILT_IN_TEMPLATE,
      { focus: [{ project: "acme", text: "ignored when block is set", block }], meetings: [], sessions: [] },
      { date: "2026-09-15", headings, wikilinks: false },
    );
    assert.match(content, /## Focus\n- \[ \] \[\[Acme\]\] - Config\/Check GeoServer Produção/);
    assert.match(content, /ips de plataforma, sem conseguir resolver secrets/);
  });

  it("keeps [-] on the first line of a carried doing block and reopens done ones", () => {
    const doingBlock = "- [-] Acme - Migrate things\n  - [x] sub done\n  - note";
    const doneBlock = "- [x] Acme - Finished thing";
    const content = daily.composeDaily(
      daily.BUILT_IN_TEMPLATE,
      {
        focus: [
          { project: null, text: "ignored", block: doingBlock },
          { project: null, text: "ignored", block: doneBlock },
        ],
        meetings: [],
        sessions: [],
      },
      { date: "2026-09-15", headings, wikilinks: false },
    );
    assert.match(content, /## Focus\n- \[-\] Acme - Migrate things\n  - \[x\] sub done\n  - note\n- \[ \] Acme - Finished thing/);
  });

  it("inserts a briefing blockquote right after the H1, and skips it entirely when empty", () => {
    const withBriefing = daily.composeDaily(
      daily.BUILT_IN_TEMPLATE,
      { briefing: "line one\nline two", focus: [{ project: null, text: "x" }], meetings: [], sessions: [] },
      { date: "2026-09-15", headings, wikilinks: false },
    );
    assert.match(withBriefing, /# 2026-09-15\n\n> \*\*Briefing:\*\*\n>\n> line one\n> line two\n\n## Focus/);

    const withoutBriefing = daily.composeDaily(
      daily.BUILT_IN_TEMPLATE,
      { briefing: "   ", focus: [{ project: null, text: "x" }], meetings: [], sessions: [] },
      { date: "2026-09-15", headings, wikilinks: false },
    );
    assert.doesNotMatch(withoutBriefing, /Briefing/);
  });

  it("matches headings case-insensitively against a Portuguese template", () => {
    const ptTemplate = `# {{date}}

## foco de hoje
-

## reuniões
-

## sessões
-
`;
    const ptHeadings: DelegationSettings["daily"]["headings"] = { focus: "Foco de hoje", meetings: "Reuniões", sessions: "Sessões" };
    const content = daily.composeDaily(
      ptTemplate,
      { focus: [{ project: "acme", text: "item a" }], meetings: ["09:30 Today"], sessions: [] },
      { date: "2026-09-15", headings: ptHeadings, wikilinks: false },
    );
    assert.match(content, /## foco de hoje\n- \[ \] acme - item a/);
    assert.match(content, /## reuniões\n- 09:30 Today/);
    assert.match(content, /## sessões\n-\n/);
  });

  it("appends a section at the end when its heading is missing from the template", () => {
    const content = daily.composeDaily(
      `# {{date}}\n\n## Focus\n-\n`,
      { focus: [], meetings: ["09:30 Today"], sessions: [] },
      { date: "2026-09-15", headings, wikilinks: false },
    );
    assert.match(content, /## Meetings\n- 09:30 Today/);
  });
});

describe("hash comparison helper", () => {
  it("is deterministic and content-sensitive", () => {
    assert.equal(daily.hashDailyContent("same"), daily.hashDailyContent("same"));
    assert.notEqual(daily.hashDailyContent("a"), daily.hashDailyContent("b"));
  });
});

describe("read/write round-trip", () => {
  const root = mkdtempSync(join(tmpdir(), "cch-daily-rw-"));

  after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it("reports missing files, then writes atomically and reads back with mtime", () => {
    const settings = fixtureSettings(root);
    const missing = daily.readDaily(settings, "2026-09-15");
    assert.equal(missing.exists, false);
    assert.equal(missing.content, "");
    assert.equal(missing.updatedAt, null);

    const written = daily.writeDaily(settings, "2026-09-15", "# hello\n");
    assert.equal(written.path, join(root, "daily", "2026-09-15.md"));
    assert.ok(existsSync(written.path));
    assert.equal(readFileSync(written.path, "utf8"), "# hello\n");

    const read = daily.readDaily(settings, "2026-09-15");
    assert.equal(read.exists, true);
    assert.equal(read.content, "# hello\n");
    assert.equal(read.updatedAt, written.updatedAt);
  });

  it("does not conflict when baseUpdatedAt matches the hub's own last write", () => {
    const settings = fixtureSettings(root);
    const first = daily.writeDaily(settings, "2026-09-17", "hub v1");
    const second = daily.writeDaily(settings, "2026-09-17", "hub v2", first.updatedAt);
    assert.equal(daily.readDaily(settings, "2026-09-17").content, "hub v2");
    assert.ok(second.updatedAt >= first.updatedAt);
  });

  it("rejects a client write whose base is older than a server-side write, but not one based on it", async () => {
    const settings = fixtureSettings(root);
    const first = daily.writeDaily(settings, "2026-09-18", "client v1", undefined, null, "client");
    await sleep(20);
    const server = daily.writeDaily(settings, "2026-09-18", "server v2", first.updatedAt);
    assert.throws(
      () => daily.writeDaily(settings, "2026-09-18", "client stale", first.updatedAt, null, "client"),
      (err: unknown) => err instanceof daily.DailyConflictError && err.content === "server v2" && err.updatedAt === server.updatedAt,
    );
    const based = daily.writeDaily(settings, "2026-09-18", "client v3", server.updatedAt, null, "client");
    const next = daily.writeDaily(settings, "2026-09-18", "client v4", based.updatedAt, null, "client");
    assert.equal(daily.readDaily(settings, "2026-09-18").content, "client v4");
    assert.ok(next.updatedAt >= based.updatedAt);
  });

  it("throws a conflict when the disk changed since baseUpdatedAt", async () => {
    const settings = fixtureSettings(root);
    const initial = daily.writeDaily(settings, "2026-09-16", "hub v1");
    await sleep(20);
    writeFileSync(join(root, "daily", "2026-09-16.md"), "edited outside the hub");
    assert.throws(
      () => daily.writeDaily(settings, "2026-09-16", "hub v2", initial.updatedAt),
      (err: unknown) => {
        assert.ok(err instanceof daily.DailyConflictError);
        assert.equal((err as InstanceType<Daily["DailyConflictError"]>).content, "edited outside the hub");
        return true;
      },
    );
    assert.equal(readFileSync(join(root, "daily", "2026-09-16.md"), "utf8"), "edited outside the hub");
  });
});

describe("watcher", () => {
  const root = mkdtempSync(join(tmpdir(), "cch-daily-watch-"));

  before(() => mkdirSync(join(root, "daily"), { recursive: true }));

  after(() => {
    daily.stopDailyWatch();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("broadcasts a disk-sourced daily event for an external write and suppresses echoes of the hub's own write", async () => {
    const settings = fixtureSettings(root);
    const events: { date: string; updatedAt: number; source: string; writeId?: string | null }[] = [];
    const unsubscribe = sse.onBroadcast((event, data) => {
      if (event === "daily") events.push(data as { date: string; updatedAt: number; source: string; writeId?: string | null });
    });

    daily.watchDaily(settings);
    writeFileSync(join(root, "daily", "2026-09-01.md"), "external content");

    const seen = await waitFor(async () => (events.length > 0 ? events[0] : null), 5000);
    assert.ok(seen);
    assert.equal(seen.date, "2026-09-01");
    assert.equal(seen.source, "disk");

    events.length = 0;
    daily.writeDaily(settings, "2026-09-02", "written by hub");
    assert.equal(events.length, 1);
    assert.equal(events[0]?.source, "hub");
    assert.equal(events[0]?.writeId, null);
    await sleep(600);
    assert.equal(events.length, 1, "echo of the hub's own write must not produce a second disk-sourced broadcast");

    events.length = 0;
    daily.writeDaily(settings, "2026-09-03", "written by hub with id", undefined, "client-write-1");
    assert.equal(events.length, 1);
    assert.equal(events[0]?.writeId, "client-write-1");
    await sleep(600);
    assert.equal(events.length, 1, "echo of a writeId'd hub write must not produce a second broadcast");

    events.length = 0;
    writeFileSync(join(root, "daily", "notes.md"), "not a daily date");
    await sleep(600);
    assert.equal(events.length, 0, "a non-daily-date filename must not produce a broadcast");

    events.length = 0;
    mkdirSync(join(root, "daily", "2026-08"), { recursive: true });
    writeFileSync(join(root, "daily", "2026-08", "2026-08-20.md"), "# archived day");
    await sleep(600);
    assert.equal(events.length, 1, "an external edit inside an archived month folder must broadcast");
    assert.equal(events[0]?.date, "2026-08-20");
    assert.equal(events[0]?.source, "disk");
    assert.equal(events[0]?.writeId, null);

    unsubscribe();
  });
});

describe("daily HTTP routes", () => {
  const box: Sandbox = makeSandbox("cch-daily-http-");
  let hub: RunningServer;

  interface HttpResult {
    status: number;
    json: unknown;
  }

  async function http(method: string, path: string, body?: unknown): Promise<HttpResult> {
    const res = await fetch(`${hub.base}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text.length > 0 ? JSON.parse(text) : null };
  }

  before(async () => {
    hub = await startServer(box, { HUB_DELEGATION: "1" });
  });

  after(async () => {
    hub.child.kill();
  });

  it("reports the feature as unavailable before a root is linked", async () => {
    const res = await http("GET", "/delegation/daily");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { enabled: false, root: null, dir: null, today: (res.json as { today: string }).today, dates: [], running: null, templatePath: null });
  });

  it("rejects a malformed date on every daily route", async () => {
    assert.equal((await http("GET", "/delegation/daily/not-a-date")).status, 400);
    assert.equal((await http("PUT", "/delegation/daily/not-a-date", { content: "x" })).status, 400);
    assert.equal((await http("POST", "/delegation/daily/nope/generate", {})).status, 400);
  });

  it("refuses to generate while the feature is disabled", async () => {
    const put = await http("PUT", "/delegation/settings", { secondBrainRoot: box.brain });
    assert.equal(put.status, 200);
    const res = await http("POST", "/delegation/daily/2026-09-15/generate", {});
    assert.equal(res.status, 400);
  });

  it("lists the linked root once enabled and round-trips a diary through PUT/GET", async () => {
    const put = await http("PUT", "/delegation/settings", { features: { daily: true } });
    assert.equal(put.status, 200);
    assert.equal((put.json as { features: { daily: boolean } }).features.daily, true);

    const overview = await http("GET", "/delegation/daily");
    assert.equal((overview.json as { enabled: boolean }).enabled, true);
    assert.equal((overview.json as { root: string | null }).root, box.brain);
    assert.deepEqual((overview.json as { dates: string[] }).dates, []);

    const write = await http("PUT", "/delegation/daily/2026-09-15", { content: "# hi\n" });
    assert.equal(write.status, 200);

    const read = await http("GET", "/delegation/daily/2026-09-15");
    assert.equal(read.status, 200);
    assert.equal((read.json as { content: string }).content, "# hi\n");
    assert.equal((read.json as { exists: boolean }).exists, true);
  });

  it("rejects calendar-invalid dates with a real root linked, and creates no file", async () => {
    for (const date of ["2026-13-40", "9999-99-99"]) {
      const get = await http("GET", `/delegation/daily/${date}`);
      assert.equal(get.status, 400);
      assert.deepEqual(get.json, { error: "date must be a valid YYYY-MM-DD" });

      const put = await http("PUT", `/delegation/daily/${date}`, { content: "should not persist" });
      assert.equal(put.status, 400);
      assert.deepEqual(put.json, { error: "date must be a valid YYYY-MM-DD" });

      assert.equal(existsSync(join(box.brain, "daily", `${date}.md`)), false);
      assert.equal(existsSync(join(box.brain, "daily", `${date.slice(0, 7)}`, `${date}.md`)), false);
    }
  });

  it("returns 400 for a malformed sessions date query", async () => {
    assert.equal((await http("GET", "/delegation/daily/sessions?date=nope")).status, 400);
    const ok = await http("GET", "/delegation/daily/sessions?date=2026-09-15");
    assert.equal(ok.status, 200);
    assert.ok(Array.isArray(ok.json));
  });

  it("launches a headless run with the vault as cwd, and 409s a concurrent generate for the same date", async () => {
    const first = await http("POST", "/delegation/daily/2026-09-20/generate", { focus: "ship the daily tab" });
    assert.equal(first.status, 201);
    const taskId = (first.json as { taskId: string }).taskId;
    assert.ok(taskId);

    const second = await http("POST", "/delegation/daily/2026-09-20/generate", {});
    assert.equal(second.status, 409);
    assert.ok((second.json as { taskId: string }).taskId);

    const detail = await waitFor(async () => {
      const res = await http("GET", `/delegation/tasks/${taskId}`);
      const task = (res.json as { task: { status: string } }).task;
      return ["completed", "attention", "failed", "interrupted", "cancelled"].includes(task.status) ? res.json : null;
    }, 15000);
    assert.equal((detail as { task: { status: string; cwd: string } }).task.status, "completed");
    assert.equal((detail as { task: { status: string; cwd: string } }).task.cwd, box.brain);

    const capture = JSON.parse(readFileSync(box.claudeCapture, "utf8")) as { cwd: string; prompt: string };
    assert.equal(capture.cwd, box.brain);
    assert.match(capture.prompt, /ship the daily tab/);
    assert.doesNotMatch(capture.prompt, /\{\{/);

    const overview = await http("GET", "/delegation/daily");
    assert.equal((overview.json as { running: unknown }).running, null);
  });

  const YESTERDAY_FIXTURE =
    "---\ntype: daily\ncreated: 2026-09-13\n---\n\n# 2026-09-13\n\n## Focus\n" +
    "- [x] acme - task one\n  - note one\n- [ ] globex - task two\n\n## Meetings\n-\n";

  it("prepare returns yesterday's top-level tasks with carry-over blocks, headings and wikilinks", async () => {
    const put = await http("PUT", "/delegation/daily/2026-09-13", { content: YESTERDAY_FIXTURE });
    assert.equal(put.status, 200);

    const res = await http("GET", "/delegation/daily/2026-09-14/prepare");
    assert.equal(res.status, 200);
    const body = res.json as {
      date: string;
      yesterday: { date: string; closed: boolean; tasks: { line: number; checked: boolean; text: string; block: string }[] } | null;
      sessionsToday: unknown[];
      headings: { focus: string; meetings: string; sessions: string };
      wikilinks: boolean;
      templatePath: string | null;
    };
    assert.equal(body.date, "2026-09-14");
    assert.ok(body.yesterday);
    assert.equal(body.yesterday!.date, "2026-09-13");
    assert.equal(body.yesterday!.closed, false);
    assert.equal(body.yesterday!.tasks.length, 2);
    assert.equal(body.yesterday!.tasks[0]!.text, "acme - task one");
    assert.equal(body.yesterday!.tasks[0]!.block, "- [x] acme - task one\n  - note one");
    assert.equal(body.yesterday!.tasks[1]!.text, "globex - task two");
    assert.equal(body.yesterday!.tasks[1]!.block, "- [ ] globex - task two");
    assert.ok(Array.isArray(body.sessionsToday));
    assert.deepEqual(body.headings, { focus: "Focus", meetings: "Meetings", sessions: "Sessions" });
    assert.equal(body.wikilinks, false);
  });

  const trailBlock = (id: string, bullets: string[]): string =>
    [`<!-- session:${id} START -->`, "", `## \`${id.slice(0, 8)}\` · 09:00 → 10:00 · 12 turns`, "", "`/repo`", "", ...bullets.map((bullet) => `- ${bullet}`), "", `<!-- session:${id} END -->`].join("\n");

  it("prepare returns yesterdayTrail from the legacy sessions file, then from the trail dir once the feature is on", async () => {
    const empty = await http("GET", "/delegation/daily/2026-09-14/prepare");
    assert.equal((empty.json as { yesterdayTrail: unknown }).yesterdayTrail, null);

    const legacyDir = join(box.brain, "fontes", "sessions");
    mkdirSync(legacyDir, { recursive: true });
    const legacyFile = join(legacyDir, "2026-09-13.md");
    writeFileSync(
      legacyFile,
      `---\ntype: fonte\n---\n\n# Sessions — 2026-09-13\n\n${trailBlock("aaaaaaaa-1", ["fixed the login redirect", "deployed the api"])}\n\n${trailBlock("bbbbbbbb-2", ["decided to drop the cache"])}\n`,
    );
    const legacy = await http("GET", "/delegation/daily/2026-09-14/prepare");
    assert.deepEqual((legacy.json as { yesterdayTrail: unknown }).yesterdayTrail, {
      path: legacyFile,
      bullets: ["fixed the login redirect", "deployed the api", "decided to drop the cache"],
    });

    const trailDir = join(box.brain, "trail");
    mkdirSync(trailDir, { recursive: true });
    const trailFile = join(trailDir, "2026-09-13.md");
    const many = Array.from({ length: 30 }, (_, index) => `bullet ${index}`);
    writeFileSync(trailFile, `# Sessions — 2026-09-13\n\n${trailBlock("cccccccc-3", many)}\n\n${trailBlock("dddddddd-4", many)}\n\n## Hub\n\n- 09:00 · not a session bullet\n`);
    assert.equal((await http("PUT", "/delegation/settings", { features: { trail: true } })).status, 200);
    const trail = await http("GET", "/delegation/daily/2026-09-14/prepare");
    const body = (trail.json as { yesterdayTrail: { path: string; bullets: string[] } }).yesterdayTrail;
    assert.equal(body.path, trailFile);
    assert.equal(body.bullets.length, 40);
    assert.equal(body.bullets[0], "bullet 0");
    assert.equal(body.bullets[30], "bullet 0");
    assert.ok(!body.bullets.includes("not a session bullet"));

    assert.equal((await http("PUT", "/delegation/settings", { features: { trail: false } })).status, 200);
    rmSync(legacyFile);
    rmSync(trailFile);
  });

  it("close-yesterday flips checkboxes on disk, stamps closed in frontmatter, and 400s on bad input", async () => {
    const closeBad = await http("POST", "/delegation/daily/not-a-date/close-yesterday", { yesterday: "2026-09-13", tasks: [] });
    assert.equal(closeBad.status, 400);

    const missingFile = await http("POST", "/delegation/daily/2026-09-14/close-yesterday", { yesterday: "2020-01-01", tasks: [] });
    assert.equal(missingFile.status, 400);

    const res = await http("POST", "/delegation/daily/2026-09-14/close-yesterday", {
      yesterday: "2026-09-13",
      tasks: [{ line: 10, checked: true }],
      summary: "ignored by design",
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { date: "2026-09-13", updatedAt: (res.json as { updatedAt: number }).updatedAt, closed: true });

    const onDisk = readFileSync(join(box.brain, "daily", "2026-09-13.md"), "utf8");
    assert.match(onDisk, /- \[x\] globex - task two/);
    assert.match(onDisk, /closed: 2026-09-14/);
    assert.doesNotMatch(onDisk, /ignored by design/);
  });

  it("flips the right task by content even when a frontmatter insert shifts every line below it", async () => {
    const settingsPut = await http("PUT", "/delegation/settings", { daily: { closedKey: "fechado" } });
    assert.equal(settingsPut.status, 200);
    assert.equal((settingsPut.json as { daily: { closedKey: string } }).daily.closedKey, "fechado");

    const write = await http("PUT", "/delegation/daily/2026-09-22", { content: REFERENCE_DIARY });
    assert.equal(write.status, 200);

    const prepare = await http("GET", "/delegation/daily/2026-09-23/prepare");
    assert.equal(prepare.status, 200);
    const yesterday = (prepare.json as { yesterday: { date: string; tasks: { line: number; text: string; checked: boolean }[] } }).yesterday!;
    assert.equal(yesterday.date, "2026-09-22");
    const initech = yesterday.tasks.find((task) => task.text.includes("initech"))!;
    assert.equal(initech.checked, false);
    const alreadyDone = yesterday.tasks.find((task) => task.text.includes("Excluir apps ACME"))!;
    assert.equal(alreadyDone.checked, true);

    const close = await http("POST", "/delegation/daily/2026-09-23/close-yesterday", {
      yesterday: "2026-09-22",
      tasks: [{ line: initech.line, checked: true }],
    });
    assert.equal(close.status, 200);
    assert.equal((close.json as { closed: boolean }).closed, true);

    const onDisk = readFileSync(join(box.brain, "daily", "2026-09-22.md"), "utf8");
    assert.match(onDisk, /fechado: 2026-09-23/);
    assert.match(onDisk, /- \[x\] \[\[initech\|Initech\]\] - Evoluir auth da aplicação analisando Docs/);
    assert.match(onDisk, /- \[x\] \[\[acme\|Acme\]\] - Excluir apps ACME Vendorly\/PAM - Portal de Agendamentos/);
    assert.match(onDisk, /- \[ \] Migração e limpeza de projetos/);

    const restore = await http("PUT", "/delegation/settings", { daily: { closedKey: "closed" } });
    assert.equal(restore.status, 200);
  });

  it("compose builds today's diary from the template, 409s when it exists, and overwrites on request", async () => {
    const first = await http("POST", "/delegation/daily/2026-09-21/compose", {
      briefing: "trail summary",
      focus: [{ project: "acme", text: "ship the daily tab" }],
      meetings: ["09:30 Today"],
    });
    assert.equal(first.status, 200);
    const firstContent = (first.json as { content: string }).content;
    assert.match(firstContent, /# 2026-09-21/);
    assert.match(firstContent, /> \*\*Briefing:\*\*/);
    assert.match(firstContent, /## Focus\n- \[ \] acme - ship the daily tab/);
    assert.match(firstContent, /## Meetings\n- 09:30 Today/);

    const conflict = await http("POST", "/delegation/daily/2026-09-21/compose", { focus: [], meetings: [] });
    assert.equal(conflict.status, 409);
    assert.equal((conflict.json as { error: string }).error, "diary exists");

    const overwritten = await http("POST", "/delegation/daily/2026-09-21/compose", {
      focus: [{ project: null, text: "replaced" }],
      meetings: [],
      overwrite: true,
    });
    assert.equal(overwritten.status, 200);
    assert.match((overwritten.json as { content: string }).content, /## Focus\n- \[ \] replaced/);
  });
});

describe("atomic file writes", () => {
  const root = mkdtempSync(join(tmpdir(), "cch-atomic-"));

  after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const failure = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });

  interface Calls {
    writes: string[];
    renames: number;
    copies: string[];
    unlinks: string[];
  }

  const stub = (rename: (attempt: number) => void, copy: () => void = () => undefined, unlink: () => void = () => undefined) => {
    const calls: Calls = { writes: [], renames: 0, copies: [], unlinks: [] };
    const ops = {
      writeFileSync: (path: string) => {
        calls.writes.push(path);
      },
      renameSync: () => {
        calls.renames += 1;
        rename(calls.renames);
      },
      copyFileSync: (from: string) => {
        calls.copies.push(from);
        copy();
      },
      unlinkSync: (path: string) => {
        calls.unlinks.push(path);
        unlink();
      },
    };
    return { ops, calls };
  };

  it("writes the target and leaves no temp file with the real filesystem", () => {
    const target = join(root, "plain.md");
    daily.writeFileAtomic(target, "plain content");
    assert.equal(readFileSync(target, "utf8"), "plain content");
    assert.deepEqual(readdirSync(root).filter((name) => name.endsWith(".tmp")), []);
  });

  it("retries the rename immediately and succeeds without copying", () => {
    const { ops, calls } = stub((attempt) => {
      if (attempt < 3) throw failure("EPERM");
    });
    daily.writeFileAtomic(join(root, "retry.md"), "x", ops);
    assert.equal(calls.renames, 3);
    assert.deepEqual(calls.copies, []);
    assert.deepEqual(calls.unlinks, []);
  });

  it("falls back to copy and removes the temp file after the retries keep failing", () => {
    for (const code of ["EPERM", "EBUSY", "EACCES"]) {
      const { ops, calls } = stub(() => {
        throw failure(code);
      });
      daily.writeFileAtomic(join(root, "fallback.md"), "x", ops);
      assert.equal(calls.renames, 4, code);
      assert.equal(calls.copies.length, 1, code);
      assert.equal(calls.copies[0], calls.writes[0], code);
      assert.deepEqual(calls.unlinks, [calls.writes[0]], code);
    }
  });

  it("still succeeds when removing the temp file after the copy fails", () => {
    const { ops, calls } = stub(
      () => {
        throw failure("EBUSY");
      },
      () => undefined,
      () => {
        throw failure("EPERM");
      },
    );
    assert.doesNotThrow(() => daily.writeFileAtomic(join(root, "unlink.md"), "x", ops));
    assert.equal(calls.copies.length, 1);
  });

  it("rethrows the copy error and removes the temp file when the fallback fails", () => {
    const { ops, calls } = stub(
      () => {
        throw failure("EPERM");
      },
      () => {
        throw failure("EACCES");
      },
    );
    assert.throws(() => daily.writeFileAtomic(join(root, "copyfail.md"), "x", ops), (err: unknown) => (err as NodeJS.ErrnoException).code === "EACCES");
    assert.deepEqual(calls.unlinks, [calls.writes[0]]);
  });

  it("rethrows any other rename error at once without retrying or copying", () => {
    const { ops, calls } = stub(() => {
      throw failure("ENOENT");
    });
    assert.throws(() => daily.writeFileAtomic(join(root, "other.md"), "x", ops), (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT");
    assert.equal(calls.renames, 1);
    assert.deepEqual(calls.copies, []);
    assert.deepEqual(calls.unlinks, [calls.writes[0]]);
  });
});
