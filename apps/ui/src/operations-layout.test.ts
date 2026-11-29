import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const operations = readFileSync(new URL("./operations.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");

const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const rule = (css: string, selector: string, inside: string | null = null): string => {
  const scope = inside === null ? css : (new RegExp(`${escape(inside)} \\{([\\s\\S]*?)\\n\\}\\n`).exec(css)?.[1] ?? "");
  const found = new RegExp(`(?:^|\\n) *${escape(selector)} \\{([^}]*)\\}`).exec(scope);
  return found?.[1] ?? "";
};

describe("the Home blocks never push into each other", () => {
  test("the Home stack spaces its sections by 24 px", () => {
    expect(rule(operations, ".ops__home")).toMatch(/gap: 24px/);
  });

  test("the summary tiles flow in a grid that wraps by width, down to 160 px tiles at 900 px", () => {
    expect(rule(operations, ".ops__tiles")).toMatch(/grid-template-columns: repeat\(auto-fit, minmax\(190px, 1fr\)\)/);
    expect(rule(operations, ".ops__tiles")).toMatch(/gap: 12px/);
    expect(rule(operations, ".ops__tiles", "@media (max-width: 900px)")).toMatch(/minmax\(160px, 1fr\)/);
  });

  test("a tile can shrink and breaks long words instead of overflowing", () => {
    const body = rule(operations, ".ops__tilebody");
    expect(body).toMatch(/min-width: 0/);
    expect(body).toMatch(/overflow-wrap: anywhere/);
    expect(rule(operations, ".ops__tile")).toMatch(/min-width: 0/);
  });

  test("project rows are stacked with a gap, can shrink, and their numbers wrap in a grid", () => {
    expect(rule(operations, ".ops__glance")).toMatch(/flex-direction: column/);
    expect(rule(operations, ".ops__glance")).toMatch(/gap: 12px/);
    expect(rule(operations, ".ops__glancerow")).toMatch(/min-width: 0/);
    expect(rule(operations, ".ops__glancenumbers")).toMatch(/repeat\(auto-fill, minmax\(220px, 1fr\)\)/);
    expect(rule(operations, ".ops__glancenumbers", "@media (max-width: 900px)")).toMatch(/minmax\(180px, 1fr\)/);
    expect(rule(operations, ".ops__glancenumber")).toMatch(/min-width: 0/);
    expect(rule(operations, ".ops__glancefigures")).toMatch(/flex-wrap: wrap/);
  });
});

describe("the preset and Claude setup blocks keep their distance", () => {
  test("the preset guide is a bordered column with a gap and a margin before the form", () => {
    const guide = rule(operations, ".ops__preset");
    expect(guide).toMatch(/flex-direction: column/);
    expect(guide).toMatch(/gap: 12px/);
    expect(guide).toMatch(/margin-bottom: 16px/);
    expect(guide).toMatch(/min-width: 0/);
  });

  test("an env key description wraps beside the key and breaks long words", () => {
    expect(rule(operations, ".ops__envdesc")).toMatch(/flex: 1 1 200px/);
    expect(rule(operations, ".ops__envdesc")).toMatch(/overflow-wrap: anywhere/);
  });

  test("the Claude box is its own bordered block that can shrink", () => {
    const box = rule(operations, ".ops__claude");
    expect(box).toMatch(/border: 1px solid/);
    expect(box).toMatch(/min-width: 0/);
  });
});

describe("the new decision, memory and banner blocks wrap instead of overflowing", () => {
  test("option buttons wrap onto lines and let long labels break", () => {
    expect(rule(operations, ".ops__optionbtns")).toMatch(/flex-wrap: wrap/);
    expect(rule(operations, ".ops__optionbtns")).toMatch(/gap: 8px/);
    expect(rule(operations, ".ops__optionbtns .act")).toMatch(/white-space: normal/);
  });

  test("a memory note takes the whole row for its dates and can shrink", () => {
    expect(rule(operations, ".ops__noteText")).toMatch(/min-width: 0/);
    expect(rule(operations, ".ops__notemeta")).toMatch(/flex: 1 1 100%/);
  });

  test("the critical banner wraps its text and buttons, and tightens its padding on narrow screens", () => {
    const banner = rule(styles, ".critical-banner");
    expect(banner).toMatch(/flex-wrap: wrap/);
    expect(banner).toMatch(/min-width: 0/);
    expect(rule(styles, ".critical-banner__text")).toMatch(/min-width: 0/);
    expect(rule(styles, ".critical-banner__actions")).toMatch(/flex-wrap: wrap/);
    expect(rule(styles, ".critical-banner", "@media (max-width: 640px)")).toMatch(/padding: 10px 16px/);
  });

  test("the banner is stronger than the amber offline banner: solid red with a heavy edge and a shadow", () => {
    const banner = rule(styles, ".critical-banner");
    expect(banner).toMatch(/background: var\(--hold\)/);
    expect(banner).toMatch(/border-bottom: 3px solid/);
    expect(banner).toMatch(/box-shadow/);
  });
});

describe("limits, goals and follow-ups keep their distance", () => {
  test("the state mark, the pin and the sum mark are at least 8 px apart in a number name", () => {
    expect(rule(operations, ".ops__glancename")).toMatch(/gap: 8px/);
    expect(rule(operations, ".ops__pinstate")).toMatch(/gap: 8px/);
    expect(rule(operations, ".ops__pinstate")).toMatch(/flex: none/);
    expect(rule(operations, ".ops__pinstate")).toMatch(/white-space: nowrap/);
  });

  test("each state has its own shape so it never relies on colour alone", () => {
    expect(rule(operations, ".ops__pinstate--ok .ops__pindot")).toMatch(/background: var\(--ok\)/);
    expect(rule(operations, ".ops__pinstate--warning .ops__pindot")).toMatch(/rotate\(45deg\)/);
    expect(rule(operations, ".ops__pinstate--critical .ops__pindot")).toMatch(/border-radius: 2px/);
    expect(rule(operations, ".ops__pinstate--unknown .ops__pindot")).toMatch(/border: 2px solid/);
    expect(rule(operations, ".ops__pinstate--unknown .ops__pindot")).toMatch(/background: transparent/);
  });

  test("the goal line has a fixed minimum height, so a row with and without a goal is the same height", () => {
    const goal = rule(operations, ".ops__goal");
    expect(goal).toMatch(/min-height: 26px/);
    expect(goal).toMatch(/gap: 4px/);
    expect(goal).toMatch(/min-width: 0/);
    expect(rule(operations, ".ops__goalbar")).toMatch(/height: 4px/);
    expect(rule(operations, ".ops__goaltext")).toMatch(/text-overflow: ellipsis/);
    expect(rule(operations, ".ops__goaltext")).toMatch(/white-space: nowrap/);
  });

  test("a project with a breach gets a left edge that is thicker than the border", () => {
    expect(rule(operations, ".ops__glancerow--critical")).toMatch(/border-left: 4px solid var\(--hold\)/);
    expect(rule(operations, ".ops__glancerow--warning")).toMatch(/border-left: 4px solid var\(--amber\)/);
  });

  test("the pin editor is a grid of two groups that becomes one column at 900 px, with 16 px between groups", () => {
    const edit = rule(operations, ".ops__pinedit");
    expect(edit).toMatch(/display: grid/);
    expect(edit).toMatch(/repeat\(auto-fit, minmax\(280px, 1fr\)\)/);
    expect(edit).toMatch(/gap: 16px/);
    expect(edit).toMatch(/min-width: 0/);
    expect(edit).toMatch(/flex: 1 1 100%/);
    expect(operations).toMatch(/@media \(max-width: 900px\) \{\n  \.ops__pinedit \{\n    grid-template-columns: minmax\(0, 1fr\);/);
  });

  test("the fields of a group sit on a two-column grid with 12 px and 16 px gaps and fill their cell", () => {
    const grid = rule(operations, ".ops__pingrid");
    expect(grid).toMatch(/repeat\(2, minmax\(0, 1fr\)\)/);
    expect(grid).toMatch(/gap: 12px 16px/);
    expect(operations).toMatch(/\.ops__pingrid \.in,\n\.ops__pingrid \.select \{[^}]*width: 100%/);
    expect(rule(operations, ".ops__pinwide")).toMatch(/grid-column: 1 \/ -1/);
  });

  test("the pin actions wrap with an 8 px gap and the summary truncates", () => {
    expect(rule(operations, ".ops__pinactions")).toMatch(/flex-wrap: wrap/);
    expect(rule(operations, ".ops__pinactions")).toMatch(/gap: 8px/);
    expect(rule(operations, ".ops__pinsummary")).toMatch(/text-overflow: ellipsis/);
    expect(rule(operations, ".ops__pinsummary")).toMatch(/flex: 1 1 100%/);
  });

  test("the follow-up row and the follow-up actions wrap with at least 8 px between controls", () => {
    for (const selector of [".ops__followup", ".ops__followactions"]) {
      expect(rule(operations, selector)).toMatch(/flex-wrap: wrap/);
      expect(rule(operations, selector)).toMatch(/gap: 8px 12px/);
    }
    expect(rule(operations, ".ops__followup .in")).toMatch(/width: 72px/);
  });

  test("the limits tag in the map is outlined, not a filled colour", () => {
    expect(rule(operations, ".ops-flow__limits rect")).toMatch(/fill: none/);
  });
});

describe("decision actions keep their distance and their height", () => {
  test("an option with an action stacks its text over a one-line, truncated action line", () => {
    expect(rule(operations, ".ops__optionbtns .ops__option")).toMatch(/flex-direction: column/);
    expect(rule(operations, ".ops__optionbtns .ops__option")).toMatch(/max-width: min\(100%, 420px\)/);
    const line = rule(operations, ".ops__optionline");
    expect(line).toMatch(/text-overflow: ellipsis/);
    expect(line).toMatch(/white-space: nowrap/);
    expect(line).toMatch(/min-height: 16px/);
  });

  test("a decision with an action reserves two lines for every option so chips keep one height", () => {
    expect(rule(operations, ".ops__optionbtns--lined .ops__option")).toMatch(/min-height: 52px/);
  });

  test("the dialog prompt box has 12 px padding, a max height and its own scroll", () => {
    const box = rule(operations, ".ops__promptbox");
    expect(box).toMatch(/padding: 12px/);
    expect(box).toMatch(/max-height: 240px/);
    expect(box).toMatch(/overflow: auto/);
    expect(box).toMatch(/white-space: pre-wrap/);
    expect(box).toMatch(/monospace/);
  });

  test("the dialog footer wraps with at least 8 px between buttons and the what-will-run block is padded", () => {
    expect(rule(operations, ".ops__actionfoot")).toMatch(/flex-wrap: wrap/);
    expect(rule(operations, ".ops__actionfoot")).toMatch(/gap: 8px 12px/);
    expect(rule(operations, ".ops__whatruns")).toMatch(/padding: 12px/);
    expect(rule(operations, ".ops__whatruns")).toMatch(/gap: 8px/);
    expect(rule(operations, ".ops__fact dd")).toMatch(/text-overflow: ellipsis/);
  });

  test("the option is shown literally in a monospace box that keeps its spaces and breaks long runs", () => {
    const box = rule(operations, ".ops__optionbox");
    expect(box).toMatch(/white-space: pre-wrap/);
    expect(box).toMatch(/overflow-wrap: anywhere/);
    expect(box).toMatch(/padding: 8px 12px/);
    expect(box).toMatch(/monospace/);
  });

  test("every box of the dialog that shows stored text renders it in logical order, as stored", () => {
    for (const selector of [".ops__promptbox", ".ops__optionbox", ".ops__fact dd"]) {
      expect(rule(operations, selector), selector).toMatch(/unicode-bidi: plaintext/);
      expect(rule(operations, selector), selector).toMatch(/white-space: pre-wrap/);
    }
  });

  test("a refusal inside the dialog sits between the scrolling body and the footer with its own padding", () => {
    expect(rule(operations, ".ops__actionerr")).toMatch(/padding: 12px 20px;/);
  });

  test("the action run line wraps with at least 8 px between its parts", () => {
    expect(rule(operations, ".ops__actionrun")).toMatch(/flex-wrap: wrap/);
    expect(rule(operations, ".ops__actionrun")).toMatch(/gap: 8px 12px/);
  });
});

describe("the conversation pill is a button that keeps its size", () => {
  test("the pill shows a pointer, a hover and a selected outline, and a focus ring drawn around it", () => {
    expect(rule(operations, ".ops-flow__tagbtn")).toMatch(/cursor: pointer/);
    expect(rule(operations, ".ops-flow__tagbtn:hover .ops-flow__tag")).toMatch(/stroke: var\(--brand\)/);
    expect(rule(operations, ".ops-flow__tagbtn:focus-visible .ops-flow__tagring")).toMatch(/stroke: var\(--text\)/);
    expect(rule(operations, ".ops-flow__tagring")).toMatch(/pointer-events: none/);
    expect(rule(operations, ".ops-flow__tagring")).toMatch(/fill: none/);
  });

  test("the question cards are padded 12 px, spaced 8 px, and a long question scrolls", () => {
    expect(rule(operations, ".ops__qcard")).toMatch(/padding: 12px/);
    expect(rule(operations, ".ops__qlist")).toMatch(/gap: 8px/);
    expect(rule(operations, ".ops__qtext")).toMatch(/overflow-y: auto/);
    expect(rule(operations, ".ops__qactions")).toMatch(/gap: 8px/);
  });

  test("the panel buttons shrink and cut a long agent name", () => {
    expect(rule(operations, ".ops-flow-inspect__btn")).toMatch(/max-width: 100%/);
    expect(rule(operations, ".ops-flow-inspect__btntext")).toMatch(/text-overflow: ellipsis/);
    expect(rule(operations, ".ops-flow-inspect__actions")).toMatch(/gap: 8px/);
  });
});
