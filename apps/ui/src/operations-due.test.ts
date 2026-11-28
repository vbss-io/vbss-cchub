import { describe, expect, test } from "vitest";
import { isOverdue, parseDue, startOfToday } from "./operations-due";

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

  test("a date that could be read two ways is not guessed", () => {
    expect(parseDue("03/04/2026")).toBeNull();
    expect(parseDue("13/13/2026")).toBeNull();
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

  test("a value that is not a date is never overdue", () => {
    expect(isOverdue("last week", now)).toBe(false);
    expect(isOverdue(null, now)).toBe(false);
    expect(isOverdue("03/04/2025", now)).toBe(false);
  });
});
