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
