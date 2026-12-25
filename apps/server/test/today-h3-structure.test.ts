import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type { DelegationSettings } from "../src/delegation-types.js";

const dataDir = mkdtempSync(join(tmpdir(), "cch-today-h3-data-"));
process.env.HUB_DATA_DIR = dataDir;
delete process.env.HUB_RESOURCE_DIR;
delete process.env.HUB_WORKSPACES_ROOT;
delete process.env.HUB_EDITOR;
delete process.env.HUB_SECOND_BRAIN;

type Store = typeof import("../src/delegation-store.js");
type Board = typeof import("../src/tasks-board.js");
type Daily = typeof import("../src/daily.js");
type Today = typeof import("../src/today.js");
type BoardTask = import("../src/tasks-board.js").BoardTask;
let store: Store;
let board: Board;
let daily: Daily;
let today: Today;

const SCHEDULED = "⏳";
const DONE = "✅";
const roots: string[] = [];

before(async () => {
  store = await import("../src/delegation-store.js");
  board = await import("../src/tasks-board.js");
  daily = await import("../src/daily.js");
  today = await import("../src/today.js");
  today.installTodayHooks();
  today.setFocusStability({ delayMs: 0, reread: null });
});

beforeEach(() => today.forgetTodayState());
afterEach(() => today.forgetTodayState());

after(async () => {
  today.removeTodayHooks();
  daily.stopDailyWatch();
  board.stopTasksBoardWatch();
  (await import("../src/db.js")).db.close();
  for (const dir of [dataDir, ...roots]) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

function dayOf(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

function shift(date: string, days: number): string {
  const at = new Date(`${date}T12:00:00`);
  at.setDate(at.getDate() + days);
  return dayOf(at);
}

const TODAY = dayOf(new Date());
const YESTERDAY = shift(TODAY, -1);
const TEMPLATE = ["---", "type: daily", "---", "", "# {{date}}", "", "## Focus", "", "- [ ]", "", "## Meetings", "", "-", ""].join("\n");

function write(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function read(root: string, rel: string): string {
  return readFileSync(join(root, rel), "utf8");
}

function project(title: string, open: string[], done: string[] = ["-"]): string {
  return [`# ${title}`, "", "## Open loops", "", ...open, "", "## Done loops", "", ...done, ""].join("\n");
}

function dailyOf(date: string, focus: string[]): string {
  return ["---", "type: daily", "---", "", `# ${date}`, "", "## Focus", "", ...focus, "", "## Meetings", "", "- 10:00 Standup", ""].join("\n");
}

function lab(projects: Record<string, string>, dailies: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "cch-today-h3-vault-"));
  roots.push(root);
  write(root, "_templates/daily.md", TEMPLATE);
  for (const [name, content] of Object.entries(projects)) write(root, `projects/${name}.md`, content);
  for (const [date, content] of Object.entries(dailies)) write(root, `daily/${date}.md`, content);
  return root;
}

function useVault(root: string): DelegationSettings {
  store.updateSettings({
    secondBrainRoot: root,
    features: { daily: true, tasks: true, trail: false, usage: false, limits: false },
    tasks: { root: "projects", doneSection: "Done loops", priorityTag: "p" },
    daily: {
      dir: "daily",
      template: "_templates/daily.md",
      wikilinks: true,
      projectOrder: [],
      focusSource: "scheduled",
      headings: { focus: "Focus", meetings: "Meetings", sessions: "Sessions", captures: "" },
    },
  });
  store.setSetting(`today.migrated.${TODAY}`, "1");
  store.setSetting(`today.migrated.${YESTERDAY}`, "1");
  return store.getSettings();
}

function flatten(tasks: BoardTask[]): BoardTask[] {
  return tasks.flatMap((task) => [task, ...flatten(task.subtasks)]);
}

function taskIn(settings: DelegationSettings, projectId: string, title: string): BoardTask {
  const found = flatten(board.readBoard(settings).tasks).find((task) => task.projectId === projectId && task.title === title);
  assert.ok(found, `${projectId}: ${title}`);
  return found;
}

const dailyRel = (date: string): string => `daily/${date}.md`;

function editProject(root: string, name: string, change: (content: string) => string): void {
  const file = join(root, `projects/${name}.md`);
  writeFileSync(file, change(readFileSync(file, "utf8")));
}

function settle(settings: DelegationSettings, date: string = TODAY): void {
  for (let round = 0; round < 3; round += 1) {
    today.flushMirrors(settings);
    today.todayApi.regenerateFocusMirror(settings, date);
  }
}

function assertSettled(settings: DelegationSettings, root: string, date: string = TODAY): void {
  const before = read(root, dailyRel(date));
  for (let round = 0; round < 3; round += 1) assert.equal(today.todayApi.regenerateFocusMirror(settings, date).changed, false, `round ${round}`);
  assert.equal(read(root, dailyRel(date)), before);
}

function focusLines(root: string, date: string = TODAY): string[] {
  const lines = read(root, dailyRel(date)).split(/\r\n|\n/);
  const start = lines.indexOf("## Focus");
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  return lines.slice(start + 2, end - 1);
}

const focusTitles = (settings: DelegationSettings): string[] => today.readToday(settings, TODAY).focus.map((entry) => entry.task.title);

const EQ = "[[globex|Globex]]";
const WK = "[[initech|Initech]]";
const SERVERS = "Jardim: Canteiros separados por planta (uma planta grande não cobrir as outras)";
const PHASE = "Fase 0: Cercas e vasos (espaço reservado no canteiro comum)";
const ZERO_A = "0a na estufa: rega_maxima 120s + LIMITE DE VASOS 60 só em canteiro novo";
const ZERO_B = "0b: limite de rega por planta no regador-novo, em modo teste (só anota) antes de cortar";
const BACKFILL = "Replantio: rega_maxima nos canteiros que já existem (anotar no caderno/lista_de_regas quais passam de 2 min hoje)";
const PROMOTE = "Levar fase 0 + ajuste do portão p/ Horta e Pomar (só depois de fechar)";
const EXTEND = "Estender pras outras áreas comuns que uma planta consegue cobrir";
const PAINT = "Oficina: Teste de Cores - Pintura";
const T3 = "T3: tinta pronta (Loja) avaliada e descartada - amostras antigas de catálogo que só cobrem madeira; o T2 cobre";
const PALETTE = "Paleta original completa no lugar da amostra - Aguardando retorno Bruno (paleta_antiga)";
const PALETTE_NOTE = "BLOCK - Paleta original completa no lugar da amostra - aguardando quem montou a paleta_antiga";
const CATALOG = "**Catálogo**: copiar os filtros da Vitrine pro Catálogo";
const MAPPING = "Lista do que a Vitrine tem e o Catálogo não";
const CONSOLE = "Balcão: avisos do Catálogo + tela de cadastro que apagava filtros  _Falta Revisar_";
const PUBLISH = "Publicar na ordem Vitrine > Catálogo > Balcão";
const STOCK = "Catálogo + Estoque: mover a ficha do Estoque quando a cor do produto muda no Catálogo";
const ORDERS = "Lista da loja: folha diária com os pedidos do dia seguinte";
const SHOWCASE = "**Vitrine**: aviso pós-venda (D+N) que sumia após a venda _Falta Revisar_";

function globexWithPhase(date: string): string {
  return project("Globex", [
    `- [-] ${SERVERS} ${SCHEDULED} ${date}`,
    `  - [x] Desenho com 3 opções de cerca ${DONE} 2026-11-12`,
    `  - [-] ${PHASE} ${SCHEDULED} ${date}`,
    `    - [x] ${ZERO_A} ${DONE} 2026-11-16`,
    `    - [ ] ${ZERO_B} ${SCHEDULED} ${date}`,
    `    - [ ] ${BACKFILL} ${SCHEDULED} ${date}`,
    `    - [ ] ${PROMOTE} ${SCHEDULED} ${date}`,
    "  - [x] Fase 1: Cadastro de canteiros e campo `canteiro`",
    `  - [ ] ${EXTEND}`,
  ]);
}

const GLOBEX_AFTER = project(
  "Globex",
  [`- [ ] ${BACKFILL} ${SCHEDULED} ${TODAY}`, "", `- [-] ${PAINT} ${SCHEDULED} ${TODAY}`, `  - [x] ${T3} ${DONE} ${TODAY}`, `  - [x] ${PALETTE}`],
  [
    `- [x] ${SERVERS} ${SCHEDULED} ${TODAY} ${DONE} ${TODAY}`,
    `  - [x] ${PHASE} ${SCHEDULED} ${TODAY}`,
    `    - [x] ${ZERO_A} ${DONE} 2026-11-16`,
    `    - [x] ${ZERO_B} ${SCHEDULED} ${TODAY}`,
    `    - [x] ${PROMOTE} ${SCHEDULED} ${TODAY}`,
    `  - [x] ${EXTEND} ${SCHEDULED} ${TODAY}`,
  ],
);

function initechBefore(): string {
  return project("Initech", [
    `- [-] ${CATALOG} #p1 ${SCHEDULED} ${TODAY}`,
    `  - [x] ${MAPPING} ${DONE} 2026-11-12`,
    `  - [-] ${CONSOLE}`,
    `  - [-] ${ORDERS}`,
    `  - [ ] ${PUBLISH}`,
    `  - [ ] ${STOCK}`,
    `- [-] ${SHOWCASE}`,
  ]);
}

function promoteInInitech(content: string): string {
  return content
    .replace(`  - [-] ${ORDERS}\n`, "")
    .replace(`  - [ ] ${STOCK}\n`, "")
    .replace(`- [-] ${SHOWCASE}`, `- [-] ${STOCK} ${SCHEDULED} ${TODAY}\n- [-] ${ORDERS} ${SCHEDULED} ${TODAY}\n- [-] ${SHOWCASE}`);
}

describe("H3 case 1: a subtask promoted to a task moves its line in today's note", () => {
  it("moves the old child line to the top level once, with its checkbox, its suffix and its note, and inserts no copy", () => {
    const root = lab(
      { initech: initechBefore() },
      {
        [TODAY]: dailyOf(TODAY, [
          `- [-] ${WK} - ${CATALOG}`,
          `  - [-] ${CONSOLE}`,
          `  - [-] ${ORDERS} _Falta Revisar_`,
          `  - [ ] ${PUBLISH}`,
          "  - [ ] ligar pro Bruno antes",
          `  - [ ] ${STOCK}`,
          "    - nota minha sobre o Estoque",
        ]),
      },
    );
    const settings = useVault(root);
    settle(settings);
    editProject(root, "initech", promoteInInitech);
    settle(settings);
    assert.deepEqual(focusLines(root), [
      `- [-] ${WK} - ${CATALOG}`,
      `  - [-] ${CONSOLE}`,
      `  - [ ] ${PUBLISH}`,
      "  - [ ] ligar pro Bruno antes",
      `- [-] ${WK} - ${STOCK}`,
      "  - nota minha sobre o Estoque",
      `- [-] ${WK} - ${ORDERS} _Falta Revisar_`,
    ]);
    assert.ok(focusTitles(settings).includes(STOCK));
    assertSettled(settings, root);
  });

  it("merges the copy the hub already wrote into one line at the project position", () => {
    const root = lab(
      { initech: promoteInInitech(initechBefore()) },
      {
        [TODAY]: dailyOf(TODAY, [
          `- [-] ${WK} - ${CATALOG}`,
          `  - [ ] ${PUBLISH}`,
          `  - [-] ${STOCK}`,
          `- [-] ${WK} - ${SHOWCASE}`,
          `- [-] ${WK} - ${STOCK}`,
        ]),
      },
    );
    const settings = useVault(root);
    settle(settings);
    const lines = focusLines(root);
    assert.equal(lines.filter((line) => line.includes(STOCK)).length, 1);
    assert.deepEqual(lines.slice(0, 3), [`- [-] ${WK} - ${CATALOG}`, `  - [ ] ${PUBLISH}`, `- [-] ${WK} - ${SHOWCASE}`]);
    assert.ok(lines.includes(`- [-] ${WK} - ${STOCK}`));
    assertSettled(settings, root);
  });
});

describe("H3 case 2: a phase added in the project nests the lines that were flat in the note", () => {
  it("creates the phase line once and moves the three lines under it, keeping the user note in place", () => {
    const root = lab(
      { globex: globexWithPhase(TODAY) },
      {
        [TODAY]: dailyOf(TODAY, [
          `- [-] ${EQ} - ${SERVERS}`,
          `  - [ ] ${ZERO_B}`,
          `  - [ ] ${BACKFILL}`,
          `  - [-] ${PROMOTE}`,
          "  - nota: testar antes de cortar",
        ]),
      },
    );
    const settings = useVault(root);
    settle(settings);
    assert.deepEqual(focusLines(root), [
      `- [-] ${EQ} - ${SERVERS}`,
      `  - [-] ${PHASE}`,
      `    - [ ] ${ZERO_B}`,
      `    - [ ] ${BACKFILL}`,
      `    - [-] ${PROMOTE}`,
      "  - nota: testar antes de cortar",
    ]);
    assertSettled(settings, root);
  });

  it("merges the copies of a note, keeps the project state and reports the copy that disagreed", () => {
    const root = lab(
      { globex: GLOBEX_AFTER },
      {
        [TODAY]: dailyOf(TODAY, [
          `- [x] ${EQ} - ${SERVERS}`,
          `  - [ ] ${ZERO_B}`,
          `  - [ ] ${BACKFILL}`,
          `  - [-] ${PROMOTE}`,
          `  - [x] ${PHASE}`,
          `    - [x] ${ZERO_B}`,
          `    - [ ] ${BACKFILL}`,
          `    - [x] ${PROMOTE}`,
          `  - [x] ${EXTEND}`,
          `- [-] ${EQ} - ${PAINT}`,
          `  - [x] ${T3}`,
        ]),
      },
    );
    const settings = useVault(root);
    settle(settings);
    assert.deepEqual(focusLines(root), [
      `- [x] ${EQ} - ${SERVERS}`,
      `  - [x] ${PHASE}`,
      `    - [x] ${ZERO_B}`,
      `    - [x] ${PROMOTE}`,
      `  - [x] ${EXTEND}`,
      `- [ ] ${EQ} - ${BACKFILL}`,
      `- [-] ${EQ} - ${PAINT}`,
      `  - [x] ${T3}`,
    ]);
    const reported = (today.readToday(settings, TODAY).outOfSync ?? []).map((item) => [item.taskTitle, item.dailyCheckbox]);
    assert.deepEqual(reported.sort(), [
      [ZERO_B, "todo"],
      [PROMOTE, "doing"],
    ]);
    assert.ok(focusTitles(settings).includes(BACKFILL));
    assertSettled(settings, root);
  });
});

describe("H3 case 3: a subtask moved out of a finished task stays visible", () => {
  it("moves its line to the top level and lists it in the focus", () => {
    const root = lab(
      { globex: globexWithPhase(TODAY) },
      {
        [TODAY]: dailyOf(TODAY, [`- [-] ${EQ} - ${SERVERS}`, `  - [-] ${PHASE}`, `    - [ ] ${ZERO_B}`, `    - [ ] ${BACKFILL}`, `    - [ ] ${PROMOTE}`]),
      },
    );
    const settings = useVault(root);
    settle(settings);
    write(root, "projects/globex.md", GLOBEX_AFTER);
    settle(settings);
    const lines = focusLines(root);
    assert.equal(lines.filter((line) => line.includes(BACKFILL)).length, 1);
    assert.ok(lines.includes(`- [ ] ${EQ} - ${BACKFILL}`), lines.join("\n"));
    assert.equal(lines.indexOf(`- [ ] ${EQ} - ${BACKFILL}`), lines.findIndex((line, index) => index > 0 && !line.startsWith(" ")));
    assert.ok(focusTitles(settings).includes(BACKFILL));
    assertSettled(settings, root);
  });
});

describe("H3 case 4: a title changed in the project renames the line", () => {
  it("renames the line to the project title and reports its checkbox when it disagrees", () => {
    const root = lab({ globex: GLOBEX_AFTER }, { [TODAY]: dailyOf(TODAY, [`- [-] ${EQ} - ${PAINT}`, `  - [x] ${T3}`, `  - [ ] ${PALETTE_NOTE}`]) });
    const settings = useVault(root);
    settle(settings);
    assert.deepEqual(focusLines(root).slice(0, 3), [`- [-] ${EQ} - ${PAINT}`, `  - [x] ${T3}`, `  - [ ] ${PALETTE}`]);
    const reported = (today.readToday(settings, TODAY).outOfSync ?? []).map((item) => item.taskTitle);
    assert.ok(reported.includes(PALETTE), reported.join("|"));
    assertSettled(settings, root);
  });
});

describe("H3: yesterday is never restructured", () => {
  it("leaves the flat lines of yesterday byte for byte", () => {
    const flat = dailyOf(YESTERDAY, [`- [-] ${EQ} - ${SERVERS}`, `  - [ ] ${ZERO_B}`, `  - [ ] ${BACKFILL}`, `  - [-] ${PROMOTE}`]);
    const root = lab({ globex: globexWithPhase(YESTERDAY) }, { [YESTERDAY]: flat });
    const settings = useVault(root);
    settle(settings, YESTERDAY);
    assert.equal(read(root, dailyRel(YESTERDAY)), flat);
  });
});

describe("H3: no path writes a copy of a line the note already has", () => {
  const RELEASE = "Release the new version";
  const PHASE_A = "Phase A of the release";
  const CHANGELOG = "Write the changelog for the release";
  const OTHER = "Other task of the day";

  it("Add to focus moves the line it finds under another parent instead of adding one", () => {
    const alpha = project("Alpha", [`- [ ] ${RELEASE} ${SCHEDULED} ${TODAY}`, `  - [ ] ${PHASE_A}`, `    - [ ] ${CHANGELOG}`]);
    const root = lab({ alpha }, { [TODAY]: dailyOf(TODAY, [`- [ ] [[alpha|Alpha]] - ${RELEASE}`, `  - [ ] ${CHANGELOG}`]) });
    const settings = useVault(root);
    settle(settings);
    const task = taskIn(settings, "alpha", CHANGELOG);
    today.todayApi.schedule(settings, { projectId: "alpha", line: task.line, raw: task.raw, date: TODAY });
    settle(settings);
    assert.deepEqual(focusLines(root), [`- [ ] [[alpha|Alpha]] - ${RELEASE}`, `  - [ ] ${PHASE_A}`, `    - [ ] ${CHANGELOG}`]);
    assert.equal(taskIn(settings, "alpha", CHANGELOG).scheduled, TODAY);
  });

  it("Plan subtasks moves the line from the wrong parent instead of adding one", () => {
    const alpha = project("Alpha", [`- [ ] ${RELEASE} ${SCHEDULED} ${TODAY}`, `  - [ ] ${CHANGELOG}`, `- [ ] ${OTHER} ${SCHEDULED} ${TODAY}`]);
    const root = lab({ alpha }, { [TODAY]: dailyOf(TODAY, [`- [ ] [[alpha|Alpha]] - ${RELEASE}`, `- [ ] [[alpha|Alpha]] - ${OTHER}`, `  - [ ] ${CHANGELOG}`]) });
    const settings = useVault(root);
    settle(settings);
    const task = taskIn(settings, "alpha", CHANGELOG);
    today.todayApi.planSubtask(settings, TODAY, { projectId: "alpha", line: task.line, raw: task.raw, planned: true });
    settle(settings);
    assert.deepEqual(focusLines(root), [`- [ ] [[alpha|Alpha]] - ${RELEASE}`, `  - [ ] ${CHANGELOG}`, `- [ ] [[alpha|Alpha]] - ${OTHER}`]);
  });

  it("an outliner reparent in Tasks moves the line under the new parent", () => {
    const alpha = project("Alpha", [`- [ ] ${RELEASE} ${SCHEDULED} ${TODAY}`, `  - [ ] ${CHANGELOG} ${SCHEDULED} ${TODAY}`, `- [ ] ${OTHER} ${SCHEDULED} ${TODAY}`]);
    const root = lab({ alpha }, { [TODAY]: dailyOf(TODAY, [`- [ ] [[alpha|Alpha]] - ${RELEASE}`, `  - [ ] ${CHANGELOG}`, `- [ ] [[alpha|Alpha]] - ${OTHER}`]) });
    const settings = useVault(root);
    settle(settings);
    const task = taskIn(settings, "alpha", CHANGELOG);
    const other = taskIn(settings, "alpha", OTHER);
    board.reparentBoardTask(settings, { projectId: "alpha", line: task.line, raw: task.raw, parent: { line: other.line, raw: other.raw } });
    settle(settings);
    assert.deepEqual(focusLines(root), [`- [ ] [[alpha|Alpha]] - ${RELEASE}`, `- [ ] [[alpha|Alpha]] - ${OTHER}`, `  - [ ] ${CHANGELOG}`]);
    assertSettled(settings, root);
  });

  it("a task created after its line was typed under another task takes that line", () => {
    const alpha = project("Alpha", [`- [ ] ${RELEASE} ${SCHEDULED} ${TODAY}`]);
    const root = lab({ alpha }, { [TODAY]: dailyOf(TODAY, [`- [ ] [[alpha|Alpha]] - ${RELEASE}`, `  - [ ] ${CHANGELOG}`]) });
    const settings = useVault(root);
    settle(settings);
    board.createBoardTask(settings, { projectId: "alpha", title: CHANGELOG, scheduled: TODAY });
    settle(settings);
    const lines = focusLines(root);
    assert.equal(lines.filter((line) => line.includes(CHANGELOG)).length, 1, lines.join("\n"));
    assert.deepEqual(lines, [`- [ ] [[alpha|Alpha]] - ${RELEASE}`, `- [ ] [[alpha|Alpha]] - ${CHANGELOG}`]);
    assertSettled(settings, root);
  });

  it("a line that could be two moved tasks is surfaced with the reason and never copied", () => {
    const alpha = project("Alpha", [
      `- [ ] ${RELEASE}`,
      `  - [ ] ${CHANGELOG} ${SCHEDULED} ${TODAY}`,
      `- [ ] ${PHASE_A}`,
      `  - [ ] ${CHANGELOG} ${SCHEDULED} ${TODAY}`,
      `- [ ] ${OTHER} ${SCHEDULED} ${TODAY}`,
    ]);
    const root = lab({ alpha }, { [TODAY]: dailyOf(TODAY, [`- [ ] [[alpha|Alpha]] - ${OTHER}`, `  - [ ] ${CHANGELOG}`]) });
    const settings = useVault(root);
    settle(settings);
    assert.equal(focusLines(root).filter((line) => line.includes(CHANGELOG)).length, 1);
    const moved = today.readToday(settings, TODAY).ambiguous.filter((item) => item.reason === "moved");
    assert.equal(moved.length, 2);
  });
});

describe("H3 fix: a Focus action that lands before the mirror never drops a tick", () => {
  const AL = "[[alpha|Alpha]]";
  const DEPLOY = "Deploy the server";
  const CHANGELOG = "Write the changelog";
  const REVIEW = "Review the docs";
  const OTHER = "Other task of the day";

  function ticked(): { root: string; settings: DelegationSettings } {
    const alpha = project("Alpha", [`- [ ] Parent job ${SCHEDULED} ${TODAY}`, `  - [ ] ${DEPLOY} ${SCHEDULED} ${TODAY}`, `  - [ ] ${CHANGELOG}`, `  - [ ] ${REVIEW} ${SCHEDULED} ${TODAY}`, `- [ ] ${OTHER}`]);
    const root = lab({ alpha }, { [TODAY]: dailyOf(TODAY, [`- [ ] ${AL} - Parent job`, `  - [ ] ${DEPLOY}`, `  - [ ] ${REVIEW}`]) });
    const settings = useVault(root);
    settle(settings);
    write(root, dailyRel(TODAY), read(root, dailyRel(TODAY)).replace(`  - [ ] ${DEPLOY}\n  - [ ] ${REVIEW}\n`, `  - [x] ${DEPLOY}\n  - [ ] ${REVIEW}\n- [ ] ${AL} - ${DEPLOY}\n`));
    return { root, settings };
  }

  function assertTickKept(settings: DelegationSettings, root: string): void {
    settle(settings);
    assert.equal(taskIn(settings, "alpha", DEPLOY).status, "done");
    const lines = focusLines(root);
    assert.equal(lines.filter((line) => line.includes(DEPLOY)).length, 1, lines.join("\n"));
    assert.ok(lines.includes(`  - [x] ${DEPLOY}`), lines.join("\n"));
    const reported = (today.readToday(settings, TODAY).outOfSync ?? []).map((item) => [item.taskTitle, item.dailyCheckbox]);
    assert.deepEqual(reported, [[DEPLOY, "todo"]]);
  }

  it("Plan subtasks applies the tick first and reports the copy that disagreed", () => {
    const { root, settings } = ticked();
    const task = taskIn(settings, "alpha", CHANGELOG);
    today.todayApi.planSubtask(settings, TODAY, { projectId: "alpha", line: task.line, raw: task.raw, planned: true });
    assertTickKept(settings, root);
    assert.ok(focusLines(root).includes(`  - [ ] ${CHANGELOG}`));
  });

  it("removing a planned subtask applies the tick first", () => {
    const { root, settings } = ticked();
    const task = taskIn(settings, "alpha", REVIEW);
    today.todayApi.planSubtask(settings, TODAY, { projectId: "alpha", line: task.line, raw: task.raw, planned: false });
    assertTickKept(settings, root);
    assert.equal(focusLines(root).some((line) => line.includes(REVIEW)), false);
  });

  it("Add to focus applies the tick first", () => {
    const { root, settings } = ticked();
    const task = taskIn(settings, "alpha", OTHER);
    today.todayApi.schedule(settings, { projectId: "alpha", line: task.line, raw: task.raw, date: TODAY });
    assertTickKept(settings, root);
    assert.ok(focusLines(root).includes(`- [ ] ${AL} - ${OTHER}`));
  });
});

describe("H3 fix: renames and lines kept in place are visible in the sync report", () => {
  it("lists the rename of case 4 with the old and the new text", () => {
    const root = lab({ globex: GLOBEX_AFTER }, { [TODAY]: dailyOf(TODAY, [`- [-] ${EQ} - ${PAINT}`, `  - [x] ${T3}`, `  - [ ] ${PALETTE_NOTE}`]) });
    const settings = useVault(root);
    settle(settings);
    const renamed = today.readToday(settings, TODAY).ambiguous.filter((item) => item.reason === "renamed");
    assert.deepEqual(
      renamed.map((item) => [item.text, item.taskId]),
      [[`${PALETTE_NOTE} -> ${PALETTE}`, taskIn(settings, "globex", PALETTE).id]],
    );
    assert.equal(renamed[0]?.line, read(root, dailyRel(TODAY)).split("\n").indexOf(`  - [ ] ${PALETTE}`));
  });

  it("lists a rename made in the project and forgets it once the line is gone", () => {
    const root = lab({ alpha: project("Alpha", [`- [ ] Ship release ${SCHEDULED} ${TODAY}`]) }, { [TODAY]: dailyOf(TODAY, ["- [ ] [[alpha|Alpha]] - Ship release _call Ana_"]) });
    const settings = useVault(root);
    settle(settings);
    const task = taskIn(settings, "alpha", "Ship release");
    board.writeBoardTaskSynced(settings, { projectId: "alpha", line: task.line, raw: task.raw, title: "Ship the new release" });
    settle(settings);
    assert.deepEqual(focusLines(root), ["- [ ] [[alpha|Alpha]] - Ship the new release _call Ana_"]);
    const renames = (): string[] => today.readToday(settings, TODAY).ambiguous.flatMap((item) => (item.reason === "renamed" ? [item.text] : []));
    assert.deepEqual(renames(), ["Ship release _call Ana_ -> Ship the new release _call Ana_"]);
    settle(settings);
    assert.deepEqual(renames(), ["Ship release _call Ana_ -> Ship the new release _call Ana_"]);
    write(root, dailyRel(TODAY), read(root, dailyRel(TODAY)).replace("- [ ] [[alpha|Alpha]] - Ship the new release _call Ana_\n", "- free line\n"));
    settle(settings);
    assert.deepEqual(renames(), []);
  });

  it("lists a line that only starts with a task title and keeps it", () => {
    const AL = "[[alpha|Alpha]]";
    const root = lab({ alpha: project("Alpha", [`- [ ] Parent job ${SCHEDULED} ${TODAY}`, `  - [ ] Deploy the server ${SCHEDULED} ${TODAY}`]) }, { [TODAY]: dailyOf(TODAY, [`- [ ] ${AL} - Parent job`, "  - [ ] Deploy the server"]) });
    const settings = useVault(root);
    settle(settings);
    write(root, dailyRel(TODAY), read(root, dailyRel(TODAY)).replace("  - [ ] Deploy the server\n", "  - [ ] Deploy the server\n  - [ ] Deploy the server again on staging for Ana\n"));
    settle(settings);
    assert.deepEqual(focusLines(root), [`- [ ] ${AL} - Parent job`, "  - [ ] Deploy the server", "  - [ ] Deploy the server again on staging for Ana"]);
    const similar = today.readToday(settings, TODAY).ambiguous.filter((item) => item.reason === "similar");
    assert.deepEqual(
      similar.map((item) => item.text),
      ["  - [ ] Deploy the server again on staging for Ana"],
    );
  });

  it("carries the suffix of a merged copy onto the line that stays", () => {
    const AL = "[[alpha|Alpha]]";
    const root = lab(
      { alpha: project("Alpha", [`- [ ] Parent job ${SCHEDULED} ${TODAY}`, `  - [ ] Deploy the server ${SCHEDULED} ${TODAY}`]) },
      { [TODAY]: dailyOf(TODAY, [`- [ ] ${AL} - Parent job`, "  - [ ] Deploy the server", `- [ ] ${AL} - Deploy the server _Falta Revisar_`, "  - nota da copia"]) },
    );
    const settings = useVault(root);
    settle(settings);
    assert.deepEqual(focusLines(root), [`- [ ] ${AL} - Parent job`, "  - [ ] Deploy the server _Falta Revisar_", "    - nota da copia"]);
    assertSettled(settings, root);
  });
});
