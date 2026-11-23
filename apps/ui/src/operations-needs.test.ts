import { describe, expect, test } from "vitest";
import { NEEDS_PREVIEW, needsYouCount, needsYouItems } from "./operations-needs";
import { decision, notification, NOW, proposal } from "./test-support/operations-fixtures";

describe("needs you", () => {
  test("merges open decisions, pending proposals and unread notifications, newest first", () => {
    const items = needsYouItems(
      [decision({ id: "d1", createdAt: NOW - 300, updatedAt: NOW - 300 }), decision({ id: "d2", status: "resolved" }), decision({ id: "d3", status: "acknowledged" })],
      [proposal({ id: "p1", createdAt: NOW - 100 }), proposal({ id: "p2", status: "approved" })],
      [notification({ id: "n1", createdAt: NOW - 200 }), notification({ id: "n2", readAt: NOW })],
    );
    expect(items.map((item) => item.key)).toEqual(["proposal:p1", "notification:n1", "decision:d1"]);
    expect(items.map((item) => item.kind)).toEqual(["proposal", "notification", "decision"]);
    expect(items.map((item) => item.at)).toEqual([NOW - 100, NOW - 200, NOW - 300]);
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
