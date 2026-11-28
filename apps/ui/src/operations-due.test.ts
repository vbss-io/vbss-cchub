import { describe, expect, test } from "vitest";
import { isOverdue, localeDayFirst, parseDue, startOfToday } from "./operations-due";

const day = (year: number, month: number, date: number): number => new Date(year, month - 1, date).getTime();

describe("parseDue", () => {
  test("reads ISO dates, with or without a time", () => {
    expect(parseDue("2026-11-28")).toBe(day(2026, 11, 28));
    expect(parseDue("2026-1-5")).toBe(day(2026, 1, 5));
    expect(parseDue("2026-11-28T09:30:00Z")).toBe(day(2026, 11, 28));
    expect(parseDue("  2026-11-28 18:00 ")).toBe(day(2026, 11, 28));
  });

  test("reads numeric dates when the order is clear", () => {
    expect(parseDue("2026/11/28")).toBe(day(2026, 11, 28));
    expect(parseDue("2026.11.28")).toBe(day(2026, 11, 28));
    expect(parseDue("28/11/2026")).toBe(day(2026, 11, 28));
    expect(parseDue("28-11-2026")).toBe(day(2026, 11, 28));
    expect(parseDue("28.11.2026")).toBe(day(2026, 11, 28));
    expect(parseDue("11/28/2026")).toBe(day(2026, 11, 28));
  });

  test("a date that could be read two ways follows the order of the viewer's locale", () => {
    expect(parseDue("03/04/2026", true)).toBe(day(2026, 4, 3));
    expect(parseDue("03/04/2026", false)).toBe(day(2026, 3, 4));
    expect(parseDue("03-04-2026", true)).toBe(day(2026, 4, 3));
  });

  test("equal parts are unambiguous and impossible ones are still refused", () => {
    expect(parseDue("05/05/2026", true)).toBe(day(2026, 5, 5));
    expect(parseDue("05/05/2026", false)).toBe(day(2026, 5, 5));
    expect(parseDue("13/13/2026", true)).toBeNull();
    expect(parseDue("31/31/2026", false)).toBeNull();
  });

  test("the default order comes from the locale of the viewer", () => {
    expect(parseDue("03/04/2026")).toBe(parseDue("03/04/2026", localeDayFirst()));
  });

  test("the day and month order of a locale is read from its date format", () => {
    expect(localeDayFirst("en-US")).toBe(false);
    expect(localeDayFirst("en-GB")).toBe(true);
    expect(localeDayFirst("pt-BR")).toBe(true);
    expect(localeDayFirst("ja-JP")).toBe(false);
  });

  test("free text, impossible dates and empty values are not dates", () => {
    for (const value of ["next Friday", "end of quarter", "2026-02-30", "2026-13-01", "0000-01-01", "31/02/2026", "", "   ", null, undefined]) expect(parseDue(value)).toBeNull();
  });
});

describe("isOverdue", () => {
  const now = new Date(2026, 10, 28, 15, 30).getTime();

  test("is computed against today, and today itself is not late", () => {
    expect(startOfToday(now)).toBe(day(2026, 11, 28));
    expect(isOverdue("2026-11-27", now)).toBe(true);
    expect(isOverdue("2026-11-28", now)).toBe(false);
    expect(isOverdue("2026-11-29", now)).toBe(false);
    expect(isOverdue("27/11/2026", now)).toBe(true);
  });

  test("a date that could be read two ways is overdue in either order once both are in the past", () => {
    expect(isOverdue("03/04/2025", now, true)).toBe(true);
    expect(isOverdue("03/04/2025", now, false)).toBe(true);
    expect(isOverdue("03/04/2027", now, true)).toBe(false);
  });

  test("a value that is not a date is never overdue", () => {
    expect(isOverdue("last week", now)).toBe(false);
    expect(isOverdue(null, now)).toBe(false);
    expect(isOverdue("13/13/2025", now)).toBe(false);
  });
});
