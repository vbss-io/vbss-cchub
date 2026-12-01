const dayStart = (year: number, month: number, day: number): number | null => {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
};

const YEAR_FIRST = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/;
const YEAR_LAST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

export function parseDueDay(due: string | null | undefined): number | null {
  const text = (due ?? "").trim();
  const first = YEAR_FIRST.exec(text);
  if (first !== null) return dayStart(Number(first[1]), Number(first[2]), Number(first[3]));
  const last = YEAR_LAST.exec(text);
  if (last === null) return null;
  const a = Number(last[1]);
  const b = Number(last[2]);
  const year = Number(last[3]);
  if (a > 12 && b <= 12) return dayStart(year, b, a);
  if (b > 12 && a <= 12) return dayStart(year, a, b);
  return a === b ? dayStart(year, a, b) : null;
}
