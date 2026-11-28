import { describe, expect, test } from "vitest";
import { NEEDS_PREVIEW, needsYouCount, needsYouItems } from "./operations-needs";
import { decision, notification, NOW, proposal } from "./test-support/operations-fixtures";

describe("needs you", () => {
  test("merges open decisions, pending proposals and unread notifications, decisions before the rest", () => {
    const items = needsYouItems(
      [decision({ id: "d1", createdAt: NOW - 300, updatedAt: NOW - 300 }), decision({ id: "d2", status: "resolved" }), decision({ id: "d3", status: "acknowledged" })],
      [proposal({ id: "p1", createdAt: NOW - 100 }), proposal({ id: "p2", status: "approved" })],
      [notification({ id: "n1", createdAt: NOW - 200 }), notification({ id: "n2", readAt: NOW })],
    );
    expect(items.map((item) => item.key)).toEqual(["decision:d1", "proposal:p1", "notification:n1"]);
    expect(items.map((item) => item.kind)).toEqual(["decision", "proposal", "notification"]);
    expect(items.map((item) => item.at)).toEqual([NOW - 300, NOW - 100, NOW - 200]);
  });

  test("critical notifications come first, newest first", () => {
    const items = needsYouItems(
      [decision({ id: "d1", due: "2026-01-01" })],
      [proposal({ id: "p1" })],
      [notification({ id: "n1", severity: "warning" }), notification({ id: "n2", severity: "critical", createdAt: NOW - 500 }), notification({ id: "n3", severity: "critical", createdAt: NOW - 100 })],
    );
    expect(items.map((item) => item.key)).toEqual(["notification:n3", "notification:n2", "decision:d1", "notification:n1", "proposal:p1"]);
  });

  test("decisions sort by due date with the overdue first, then undated by newest", () => {
    const items = needsYouItems(
      [
        decision({ id: "late", due: "2026-12-24" }),
        decision({ id: "none-old", due: null, createdAt: NOW - 900 }),
        decision({ id: "overdue", due: "2026-11-01" }),
        decision({ id: "none-new", due: null, createdAt: NOW - 10 }),
        decision({ id: "soon", due: "2026-11-20" }),
        decision({ id: "empty-due", due: "", createdAt: NOW - 50 }),
      ],
      [],
      [],
    );
    expect(items.map((item) => item.key)).toEqual(["decision:overdue", "decision:soon", "decision:late", "decision:none-new", "decision:empty-due", "decision:none-old"]);
  });

  test("due is parsed: numeric dates sort with ISO ones, and text that is not a date sorts after the dated ones", () => {
    const items = needsYouItems(
      [
        decision({ id: "text", due: "next Friday", createdAt: NOW - 10 }),
        decision({ id: "dmy", due: "25/12/2026", createdAt: NOW - 20 }),
        decision({ id: "iso-late", due: "2026-12-20" }),
        decision({ id: "iso-early", due: "2026-11-02T10:00:00Z" }),
        decision({ id: "ambiguous", due: "13/13/2026", createdAt: NOW - 30 }),
      ],
      [],
      [],
    );
    expect(items.map((item) => item.key)).toEqual(["decision:iso-early", "decision:iso-late", "decision:dmy", "decision:text", "decision:ambiguous"]);
  });

  test("the rest (proposals and quieter notifications) go by date", () => {
    const items = needsYouItems([], [proposal({ id: "p1", createdAt: NOW - 300 })], [notification({ id: "n1", createdAt: NOW - 100 }), notification({ id: "n2", createdAt: NOW - 500 })]);
    expect(items.map((item) => item.key)).toEqual(["notification:n1", "proposal:p1", "notification:n2"]);
  });

  test("sections that are not loaded contribute nothing", () => {
    expect(needsYouItems(null, null, null)).toEqual([]);
    expect(needsYouItems(null, [proposal()], null)).toHaveLength(1);
  });

  test("the preview shows three items", () => {
    expect(NEEDS_PREVIEW).toBe(3);
  });

  test("the count adds the three kinds and is unknown while any section is unknown", () => {
    expect(needsYouCount([decision()], [proposal()], [notification()])).toBe(3);
    expect(needsYouCount([], [], [])).toBe(0);
    expect(needsYouCount(null, [], [])).toBeNull();
    expect(needsYouCount([], null, [])).toBeNull();
    expect(needsYouCount([], [], null)).toBeNull();
  });
});
