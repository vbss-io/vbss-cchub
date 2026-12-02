const ACRONYMS: ReadonlySet<string> = new Set(["tls", "ci", "ai", "mrr", "api", "cpu", "url", "p50", "p95", "arr", "ssl", "dns", "http", "https", "sql", "sdk", "ui", "ux", "id", "ip", "gpu", "ram", "vm", "seo", "roi", "kpi"]);
const KEEP_LOWER = /^[45]xx$/;
const RAW_NAME = /^[a-z0-9_]+$/;

export function humanizeMetric(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "" || !RAW_NAME.test(trimmed)) return name;
  const words = trimmed.split("_").filter((word) => word !== "");
  if (words.length === 0) return name;
  return words
    .map((word, at) => {
      if (ACRONYMS.has(word)) return word.toUpperCase();
      if (KEEP_LOWER.test(word)) return word;
      return at === 0 ? `${word.charAt(0).toUpperCase()}${word.slice(1)}` : word;
    })
    .join(" ");
}
