const dayStart = (year: number, month: number, day: number): number | null => {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
};

const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/;

const YEAR_FIRST = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/;

const YEAR_LAST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

export function localeDayFirst(locale?: string): boolean {
  const parts = new Intl.DateTimeFormat(locale).formatToParts(new Date(2000, 10, 22));
  return parts.findIndex((part) => part.type === "day") < parts.findIndex((part) => part.type === "month");
}

let viewerDayFirst: boolean | null = null;

const viewerOrder = (): boolean => {
  viewerDayFirst ??= localeDayFirst();
  return viewerDayFirst;
};

export function parseDue(due: string | null | undefined, dayFirst: boolean = viewerOrder()): number | null {
  const text = (due ?? "").trim();
  if (text.length === 0) return null;
  const iso = ISO.exec(text) ?? YEAR_FIRST.exec(text);
  if (iso !== null) return dayStart(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const last = YEAR_LAST.exec(text);
  if (last === null) return null;
  const first = Number(last[1]);
  const second = Number(last[2]);
  const year = Number(last[3]);
  if (first > 12 && second <= 12) return dayStart(year, second, first);
  if (second > 12 && first <= 12) return dayStart(year, first, second);
  if (first > 12 || second > 12) return null;
  return first === second || !dayFirst ? dayStart(year, first, second) : dayStart(year, second, first);
}

export const startOfToday = (now: number): number => {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

export function isOverdue(due: string | null | undefined, now: number, dayFirst?: boolean): boolean {
  const parsed = parseDue(due, dayFirst);
  return parsed !== null && parsed < startOfToday(now);
}
