export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const SLUG_MAX = 40;
export const SLUG_FALLBACK = "project";

export interface ProjectRef {
  id: string;
  slug: string;
}

const trimHyphens = (text: string): string => text.replace(/^-+|-+$/g, "");

export function slugify(name: string): string {
  const folded = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  const base = trimHyphens(trimHyphens(folded).slice(0, SLUG_MAX));
  return base === "" ? SLUG_FALLBACK : base;
}

export function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let attempt = 2; ; attempt += 1) {
    const suffix = `-${attempt}`;
    const candidate = `${trimHyphens(base.slice(0, SLUG_MAX - suffix.length))}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function resolveProjectRef(reference: string, projects: readonly ProjectRef[]): string {
  const text = reference.trim();
  const exact = projects.find((project) => project.id === text);
  if (exact) return exact.id;
  const lower = text.toLowerCase();
  const bySlug = projects.find((project) => project.slug === lower);
  if (bySlug) return bySlug.id;
  return projects.find((project) => project.id.toLowerCase() === lower)?.id ?? reference;
}

export const resolveProjectRefs = (references: readonly string[], projects: readonly ProjectRef[]): string[] => references.map((reference) => resolveProjectRef(reference, projects));
