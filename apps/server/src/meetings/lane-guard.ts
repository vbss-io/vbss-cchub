import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { GuardPolicy } from "../share-types.js";

const MAX_ENTRIES = 100_000;
const MAX_POLICY_CHARS = 30_000;
const PARALLEL_FOLDERS = 64;

const SECRET_FOLDERS = ["env", ".envs", ".local", ".kube", ".azure", ".aws", ".ssh", ".gnupg", ".docker", ".npm", ".git"];
const UNSCANNED_FOLDERS = ["node_modules", ".next", "target"];
const SECRET_FILES = [
  ".env*",
  "*.env",
  "*.env.*",
  ".npmrc",
  ".netrc",
  "*.mcp.json*",
  ".claude.json",
  "settings.local.json",
  "*credentials*",
  "*.pem",
  "*.key",
  "*.pfx",
  "*.p12",
  "*.jks",
  "*.keystore",
  "*.tfvars*",
  "*.tfstate*",
  "*kubeconfig*",
  "id_rsa*",
  "id_ed25519*",
  "hub.db*",
  "hub.token",
];
const DATA_TYPES = ["json", "yaml", "yml", "toml", "ini", "cfg", "conf", "txt", "md", "xml", "csv", "properties"];
const SECRET_DATA_FILES = DATA_TYPES.flatMap((type) => [`**/*secret*.${type}`, `**/*secret*/**/*.${type}`]);
const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|cs|rb|php|kt|swift|c|h|cpp|hpp|vue|svelte|css|scss|html|sql|sh|ps1)$/i;
const SECRET_WORD = /secret/i;
const DOC_FILE = /\.(md|mdx|markdown|txt|rst|adoc|html?|ya?ml|tf|drawio)$/i;

const nameMatcher = (glob: string): RegExp => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");

const SECRET_FILE_NAMES = SECRET_FILES.map(nameMatcher);
const CLOSED_FOLDER_NAMES = [...SECRET_FOLDERS, ...UNSCANNED_FOLDERS, "*credentials*"].map(nameMatcher);

export const SECRET_DENY_RULES = [...SECRET_FOLDERS.map((folder) => `Read(**/${folder}/**)`), ...SECRET_FILES.map((file) => `Read(**/${file})`), ...SECRET_DATA_FILES.map((glob) => `Read(${glob})`)];

export const isSecretFile = (name: string, inSecretFolder = false): boolean =>
  SECRET_FILE_NAMES.some((matcher) => matcher.test(name)) || ((inSecretFolder || SECRET_WORD.test(name)) && !SOURCE_FILE.test(name));

export const isClosedFolder = (name: string): boolean => CLOSED_FOLDER_NAMES.some((matcher) => matcher.test(name));

interface Folder {
  path: string;
  secret: boolean;
}

export interface ScannedRoot {
  path: string;
  closed: string[] | null;
  docs: string[];
}

export interface TreeScan {
  roots: ScannedRoot[];
}

async function scanRoot(root: string, budget: { entries: number }): Promise<ScannedRoot> {
  const closed: string[] = [];
  const docs: string[] = [];
  const unlisted: ScannedRoot = { path: root, closed: null, docs: [] };
  let level: Folder[] = [{ path: "", secret: false }];
  while (level.length > 0) {
    const next: Folder[] = [];
    for (let start = 0; start < level.length; start += PARALLEL_FOLDERS) {
      const batch = level.slice(start, start + PARALLEL_FOLDERS);
      const listed = await Promise.all(batch.map((folder) => readdir(join(root, folder.path), { withFileTypes: true }).catch((): Dirent[] | null => null)));
      for (const [index, folder] of batch.entries()) {
        const entries = listed[index];
        if (!entries) {
          if (folder.path === "") return unlisted;
          closed.push(`/${folder.path}`);
          continue;
        }
        budget.entries -= entries.length;
        if (budget.entries < 0) return unlisted;
        for (const entry of entries) {
          const path = folder.path === "" ? entry.name : `${folder.path}/${entry.name}`;
          if (entry.isSymbolicLink() || (entry.isDirectory() ? isClosedFolder(entry.name) : isSecretFile(entry.name, folder.secret))) closed.push(`/${path}`);
          else if (entry.isDirectory()) next.push({ path, secret: folder.secret || SECRET_WORD.test(entry.name) });
          else if (DOC_FILE.test(entry.name)) docs.push(path);
        }
      }
    }
    level = next;
  }
  return { path: root, closed: closed.sort(), docs };
}

export async function scanTree(roots: readonly string[], maxEntries = MAX_ENTRIES): Promise<TreeScan> {
  const budget = { entries: maxEntries };
  const scanned: ScannedRoot[] = [];
  for (const path of roots) scanned.push(await scanRoot(path, budget));
  return { roots: scanned };
}

export function guardPolicyOf(scan: TreeScan, deny: string[]): GuardPolicy {
  if (scan.roots.every((root) => root.closed !== null)) {
    const policy: GuardPolicy = { mcp: [], roots: scan.roots.map(({ path, closed }) => ({ path, file: false, exclude: closed ?? [] })), deny };
    if (JSON.stringify(policy).length <= MAX_POLICY_CHARS) return policy;
  }
  const everywhere = [...SECRET_FOLDERS, ...SECRET_FILES, ...SECRET_DATA_FILES];
  return { mcp: [], roots: scan.roots.map(({ path }) => ({ path, file: false, exclude: everywhere })), deny };
}

export async function meetingGuardPolicy(roots: readonly string[], deny: string[], maxEntries = MAX_ENTRIES): Promise<GuardPolicy> {
  return guardPolicyOf(await scanTree(roots, maxEntries), deny);
}
