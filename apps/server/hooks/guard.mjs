import { readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const SECRET_PATH = /(^|[\\/])(\.env(\.[^\\/]*)?|[^\\/]*\.(pem|key|pfx|p12)|id_rsa[^\\/]*|id_ed25519[^\\/]*|\.mcp\.json|\.claude\.json|settings\.local\.json|credentials[^\\/]*|hub\.token|hub\.db)$/i;
const PROC_ENV = /(^|[\\/])proc[\\/]([^\\/]+[\\/])?environ$|(^|[\\/])proc[\\/]self([\\/]|$)/i;
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;
const NOT_SECRET_NAME = /(URL|PATH|DIR|SOCK|FILE|NAME|SCOPE|LABEL|PORT|TARGET|MODE|SHELL|REGION|TYPE|PROMPTS|SDK|PROJECT_ID)$/i;
const SECRET_VALUES = Object.entries(process.env)
  .filter(([key, value]) => typeof value === "string" && value.length >= 12 && SECRET_NAME.test(key) && !NOT_SECRET_NAME.test(key))
  .map(([, value]) => value);
const SECRET_DIR = /[\\/]\.(ssh|aws|azure|gnupg)([\\/]|$)|[\\/]\.git[\\/]config$/i;
const CONFIG_WRITE = /(^|[\\/])(\.claude|\.github|\.husky|\.vscode|\.codex)([\\/]|$)|(^|[\\/])(CLAUDE\.md|AGENTS\.md|\.mcp\.json|settings(\.local)?\.json|\.gitattributes|\.gitmodules)$|[\\/]\.git([\\/]|$)/i;
const SECRET_MENTION = /\.env\b|\.pem\b|\bid_rsa|\bid_ed25519|\.mcp\.json|\.claude\.json|settings\.local\.json|hub\.token|hub\.db|[\\/]\.ssh[\\/]|[\\/]\.aws[\\/]/i;
const HUB_API = /(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]):43(1[0-9]|[2-9][0-9])\b|\/delegation\/|hub_delegate|mcp\.cjs/i;
const DESTRUCTIVE = [
  /\bgit\s+(push|commit|reset|rebase|checkout|restore|clean|branch\s+-D|stash\s+drop|filter-branch|update-ref|reflog\s+expire)\b/i,
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-r|-rf|-fr)\b/i,
  /\b(rmdir|rd)\b\s+\/s/i,
  /\bdel\b\s+.*\/[sq]/i,
  /\bRemove-Item\b.*-Recurse/i,
  /(^|[\s;&|(`])(format|diskpart|mkfs(\.\w+)?|shutdown|reboot)(\.exe|\.com)?(\s|$)/i,
  /\b(npm|pnpm|yarn)\s+publish\b/i,
  /\bnpm\s+install\s+(-g|--global)\b/i,
  /\b(vercel|az|kubectl|helm|docker|terraform|pulumi|gh\s+release|gh\s+pr\s+merge|gcloud|aws)\b/i,
  /\b(curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|Start-BitsTransfer|certutil\s+-urlcache|bitsadmin)\b/i,
  /\b(ssh|scp|sftp|rsync|ftp|telnet|nc|ncat|netcat)\b/i,
  /\b(reg|regedit)\b\s+(add|delete|import)/i,
  /\b(schtasks|New-ScheduledTask|Register-ScheduledTask)\b/i,
  /\bpowershell\b.*-(enc|encodedcommand)\b/i,
];
const SHELL_ONLY = [
  /\b(node|nodejs|deno|bun|python3?|py|ruby|perl|php|pwsh|powershell|bash|sh|zsh|cmd)\b[^|&;\n]*\s-{1,2}(e|c|eval|command|encodedcommand|exec)\b/i,
  /\bcmd(\.exe)?\s+\/[ck]\b/i,
  /\bgit\s+config\b/i,
  /\bfind\b[^|&;\n]*\s-delete\b/i,
  /\b(npm|pnpm|yarn|bun)\s+(i|install|add|ci|exec|dlx|x)\b/i,
  /\b(npx|pipx?|pip3|uv|cargo\s+install|gem\s+install|choco|winget|scoop)\b/i,
  /(^|[\s;&|(`])(env|printenv|set)(\.exe)?(\s|$)/i,
  /\b(ANTHROPIC|AWS|GOOGLE|HUB|NGROK)_[A-Z0-9_]+\b/i,
  /\benv:/i,
  /GetEnvironmentVariable|\bEnvironment\]::|\bGet-ChildItem\s+env:|\$env:|\bprocess\.env\b|os\.environ/i,
  /[\\/]proc[\\/][^\s]*environ|\benviron\b/i,
  /(^|[\s;&|(`])(claude|codex|cchub)(\.exe|\.cmd)?(\s|$)/i,
  /share-artifacts[\\/]/i,
];
const SCRIPT_FILE = /\.(ps1|sh|bat|cmd|py|js|mjs|cjs|ts|rb|pl)$/i;
const CONFIG_FILE = /(^|[\\/])(package\.json|Makefile|justfile|Taskfile\.ya?ml|.*\.(ya?ml|toml)|.*\.config\.(js|cjs|mjs|ts))$/i;

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(data));
  });
}

let guardName = "share";

function deny(reason) {
  process.stdout.write(
    `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `CC Hub ${guardName} guard: ${reason}` } })}\n`,
  );
  process.exit(0);
}

const text = (value) => (typeof value === "string" ? value : "");

function insideScope(path, scope, base) {
  if (!path) return false;
  const target = resolve(base || process.cwd(), path).toLowerCase();
  const root = resolve(scope).toLowerCase();
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
}

function checkPaths(input) {
  const paths = [input.file_path, input.path, input.notebook_path, input.pattern].map(text).filter(Boolean);
  for (const path of paths) {
    if (SECRET_PATH.test(path) || SECRET_DIR.test(path) || PROC_ENV.test(path)) return `secret file or folder (${path})`;
  }
  return null;
}

function checkContent(content, label) {
  if (!content) return null;
  if (SECRET_MENTION.test(content)) return `${label} mentions a secret file`;
  for (const value of SECRET_VALUES) if (content.includes(value)) return `${label} contains a secret value`;
  for (const rule of DESTRUCTIVE) if (rule.test(content)) return `${label} contains a blocked command (${rule.source.slice(0, 40)})`;
  if (HUB_API.test(content)) return `${label} targets the hub API`;
  return null;
}

const ALLOW = "allow";
const OPS_SECRET_SEGMENT = /^\.(ssh|aws|azure|kube|gnupg|docker)$/i;
const OPS_SECRET_NAME = /^(\.env|\.env\..*|.*\.env|.*\.mcp\.json.*|.*\.(pem|key|pfx|p12)|id_rsa.*|id_ed25519.*|\.?credentials.*|.*kubeconfig.*|settings\.local\.json|\.claude\.json|hub\.db.*|hub\.token)$/i;
const GCLOUD_DIR = /(^|[\\/])\.config[\\/]+gcloud([\\/]|$)/i;
const GLOB_CHARS = /[*?[\]{}]/;
const PATH_KEYS = ["file_path", "path", "notebook_path"];
const SEARCH_TOOLS = new Set(["Grep", "Glob", "LS"]);
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

const isTextList = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");

function readPolicy() {
  const raw = process.env.HUB_GUARD_POLICY;
  if (raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw);
    const roots = Array.isArray(parsed?.roots) && parsed.roots.every((root) => root && typeof root.path === "string" && typeof root.file === "boolean" && isTextList(root.exclude));
    return roots && isTextList(parsed.mcp) && isTextList(parsed.deny) ? parsed : false;
  } catch {
    return false;
  }
}

const fold = (path) => (process.platform === "win32" || process.platform === "darwin" ? path.toLowerCase() : path);

function within(target, root) {
  const rel = relative(fold(root), fold(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function variants(path) {
  try {
    const real = realpathSync.native(path);
    return real === path ? [path] : [path, real];
  } catch {
    return [path];
  }
}

function isDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function secretKind(path) {
  const segments = path.split(/[\\/]+/).filter(Boolean);
  if (segments.some((segment) => OPS_SECRET_SEGMENT.test(segment)) || GCLOUD_DIR.test(path)) return "secret folder";
  if (OPS_SECRET_NAME.test(segments[segments.length - 1] ?? "") || PROC_ENV.test(path)) return "secret file";
  return null;
}

function stripTrailing(path) {
  if (process.platform !== "win32") return path;
  let invalid = false;
  const stripped = path.replace(/[^\\/]+/g, (segment) => {
    if (segment === "." || segment === "..") return segment;
    const kept = segment.replace(/[. ]+$/, "");
    if (kept === "") invalid = true;
    return kept;
  });
  return invalid ? null : stripped;
}

const declared = (path) => stripTrailing(path) ?? path;

function denied(policy) {
  return policy.deny.flatMap((path) => variants(resolve(declared(path))));
}

const globText = (glob) => declared(glob).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");

function excludePattern(glob) {
  const pattern = globText(glob);
  if (pattern.startsWith("/")) return pattern.replace(/^\/+/, "");
  return pattern.includes("/") ? pattern : `**/${pattern}`;
}

function excludeMatcher(glob) {
  const pattern = excludePattern(glob);
  let out = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*" && pattern[index + 1] === "*") {
      const slash = pattern[index + 2] === "/";
      out += slash ? "(?:[^/]*/)*" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}(?:/.*)?$`, "i");
}

function mayContain(dir, glob) {
  const pattern = excludePattern(glob);
  const fixed = [];
  for (const segment of pattern.split("/")) {
    if (GLOB_CHARS.test(segment)) break;
    fixed.push(segment);
  }
  const prefix = fixed.join("/").toLowerCase();
  const folder = dir.toLowerCase();
  return prefix === "" || folder === "" || prefix === folder || prefix.startsWith(`${folder}/`) || folder.startsWith(`${prefix}/`);
}

function matchRoots(policy, candidate) {
  const found = [];
  for (const root of policy.roots) {
    for (const base of variants(resolve(declared(root.path)))) {
      if (root.file ? fold(candidate) === fold(base) : within(candidate, base)) {
        found.push({ root, base });
        break;
      }
    }
  }
  return found;
}

const MAX_HAND_OVER = 3;

function excludedFolder(glob) {
  const segments = excludePattern(glob).split("/").filter(Boolean);
  if (segments[segments.length - 1] === "**") segments.pop();
  return segments.length === 0 || segments.some((segment) => GLOB_CHARS.test(segment)) ? null : segments;
}

function excludedPath(match, rel, glob) {
  const matcher = excludeMatcher(glob);
  const segments = rel === "" ? [] : rel.split("/");
  for (let length = 0; length <= segments.length; length += 1) {
    const prefix = segments.slice(0, length).join("/");
    if ((prefix !== "" && matcher.test(prefix)) || matcher.test(prefix === "" ? LISTING_PROBE : `${prefix}/${LISTING_PROBE}`)) return join(match.base, ...segments.slice(0, length));
  }
  return match.base;
}

const excludedVerdict = (match, rel, globs, label) => ({ refusal: `excluded by the source (${label})`, overrides: globs.map((glob) => excludedPath(match, rel, glob)) });

function settle(matches, verdicts) {
  const refused = verdicts.filter((verdict) => verdict !== null);
  if (refused.length === 0) return null;
  const hard = refused.find((verdict) => verdict.overrides === null);
  if (hard) return hard.refusal;
  const limits = refused.flatMap((verdict) => verdict.overrides);
  const granted = matches.some((match, index) => verdicts[index] === null && limits.every((limit) => within(match.base, limit)));
  return granted ? null : (refused[0]?.refusal ?? null);
}

function handedOver(policy, match, glob, depth) {
  const segments = excludedFolder(glob);
  if (segments === null || depth >= MAX_HAND_OVER) return false;
  const folder = join(match.base, ...segments);
  return checkTarget(policy, folder, folder, true, depth + 1, folder) === null;
}

function targetVerdict(policy, match, candidate, target, contentSearch, depth) {
  if (match.root.file) return null;
  const rel = relative(fold(match.base), fold(candidate)).split(sep).join("/");
  const hits = rel === "" ? [] : match.root.exclude.filter((glob) => excludeMatcher(glob).test(rel));
  const covers = contentSearch && isDir(candidate) && match.root.exclude.some((glob) => mayContain(rel, glob) && !handedOver(policy, match, glob, depth));
  if (hits.length > 0) return { ...excludedVerdict(match, rel, hits, target), overrides: covers ? null : hits.map((glob) => excludedPath(match, rel, glob)) };
  if (covers) return { refusal: `the search covers a folder excluded by the source; search a narrower folder or read files directly (${target})`, overrides: null };
  return null;
}

function checkTarget(policy, target, cwd, contentSearch, depth = 0, lowestBase = null) {
  for (const candidate of variants(resolve(cwd, target))) {
    const secret = secretKind(candidate);
    if (secret) return `${secret} (${target})`;
    for (const blocked of denied(policy)) {
      if (within(candidate, blocked)) return `the hub data folder and the run configuration are off limits (${target})`;
      if (contentSearch && within(blocked, candidate)) return `the search would cover the hub data folder (${target})`;
    }
    const matches = matchRoots(policy, candidate).filter((match) => lowestBase === null || within(match.base, lowestBase));
    if (matches.length === 0) return `outside the sources of this run (${target})`;
    const refusal = settle(matches, matches.map((match) => targetVerdict(policy, match, candidate, target, contentSearch, depth)));
    if (refusal !== null) return refusal;
  }
  return null;
}

function staticPrefix(pattern) {
  let out = "";
  for (const part of pattern.split(/([\\/]+)/)) {
    if (GLOB_CHARS.test(part)) break;
    out += part;
  }
  return out;
}

const MAX_ALTERNATIVES = 64;
const LISTING_PROBE = "\u0000";

function braceRange(pattern) {
  for (let open = pattern.indexOf("{"); open >= 0; open = pattern.indexOf("{", open + 1)) {
    let depth = 0;
    let start = open + 1;
    const parts = [];
    for (let index = open; index < pattern.length; index += 1) {
      const char = pattern[index];
      if (char === "{") depth += 1;
      else if (char === "," && depth === 1) {
        parts.push(pattern.slice(start, index));
        start = index + 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          parts.push(pattern.slice(start, index));
          if (parts.length > 1) return { open, close: index, parts };
          break;
        }
      }
    }
  }
  return null;
}

function expandBraces(pattern) {
  const done = [];
  const queue = [pattern];
  while (queue.length > 0) {
    const item = queue.shift();
    const range = braceRange(item);
    if (range === null) done.push(item);
    else for (const part of range.parts) queue.push(item.slice(0, range.open) + part + item.slice(range.close + 1));
    if (done.length + queue.length > MAX_ALTERNATIVES) return null;
  }
  return done;
}

function segmentMatcher(segment) {
  let out = "";
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index];
    const close = char === "[" ? segment.indexOf("]", index + 2) : -1;
    if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else if (close > 0) {
      const body = segment.slice(index + 1, close).replace(/\\/g, "\\\\");
      out += `[${body.startsWith("!") ? `^${body.slice(1)}` : body}]`;
      index = close;
    } else out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  try {
    return new RegExp(`^${out}$`, process.platform === "win32" || process.platform === "darwin" ? "i" : "");
  } catch {
    return /^/;
  }
}

function reaches(pattern, target) {
  const seen = new Map();
  const step = (at, depth) => {
    const key = `${at}:${depth}`;
    if (seen.has(key)) return seen.get(key);
    let result;
    if (depth === target.length) result = at < pattern.length;
    else if (at === pattern.length) result = false;
    else if (pattern[at] === "**") result = step(at + 1, depth) || step(at, depth + 1);
    else result = segmentMatcher(pattern[at]).test(target[depth]) && step(at + 1, depth + 1);
    seen.set(key, result);
    return result;
  };
  return step(0, 0);
}

const GLOBSTAR = Object.freeze({ globstar: true });
const SPECIAL_CHAR = /[*?[\]{}]/;

function wildToken(segment) {
  let last = -1;
  for (let index = 0; index < segment.length; index += 1) if (SPECIAL_CHAR.test(segment[index])) last = index;
  return {
    wild: segment,
    matcher: /[{}]/.test(segment) ? null : segmentMatcher(segment),
    head: fold(segment.slice(0, Math.max(segment.search(SPECIAL_CHAR), 0))),
    tail: fold(segment.slice(last + 1)),
  };
}

function segmentTokens(segments) {
  const out = [];
  for (const segment of segments) {
    if (segment === "." || segment === "") continue;
    if (segment === "**") out.push(GLOBSTAR);
    else if (segment.includes("**")) out.push(wildToken(`${segment.slice(0, segment.indexOf("**"))}*`), GLOBSTAR);
    else out.push(GLOB_CHARS.test(segment) ? wildToken(segment) : { literal: segment });
  }
  return out;
}

const wildMatches = (token, name) => token.matcher === null || token.matcher.test(name) || fold(token.wild) === fold(name);

function sameSegment(a, b) {
  if ("literal" in a && "literal" in b) return fold(a.literal) === fold(b.literal);
  if ("literal" in a) return wildMatches(b, a.literal);
  if ("literal" in b) return wildMatches(a, b.literal);
  return (a.head.startsWith(b.head) || b.head.startsWith(a.head)) && (a.tail.endsWith(b.tail) || b.tail.endsWith(a.tail));
}

function intersects(left, right) {
  const seen = new Map();
  const step = (i, j) => {
    if (i === left.length && j === right.length) return true;
    const key = `${i}:${j}`;
    if (seen.has(key)) return seen.get(key);
    const a = left[i];
    const b = right[j];
    let result = false;
    if (a === GLOBSTAR) result = step(i + 1, j) || (j < right.length && step(i, j + 1));
    if (!result && b === GLOBSTAR) result = step(i, j + 1) || (i < left.length && step(i + 1, j));
    if (!result && a !== undefined && b !== undefined && a !== GLOBSTAR && b !== GLOBSTAR) result = sameSegment(a, b) && step(i + 1, j + 1);
    seen.set(key, result);
    return result;
  };
  return step(0, 0);
}

function excludedContent(glob) {
  const segments = excludePattern(glob).split("/").filter(Boolean);
  const folder = segments[segments.length - 1] === "**" ? segments.slice(0, -1) : segments;
  const name = folder.length === 2 && folder[0] === "**" && !GLOB_CHARS.test(folder[1]) ? folder[1] : null;
  return { name, reach: [...segmentTokens(folder), wildToken("*"), GLOBSTAR] };
}

const MAX_NAME_WALK = 20000;

function holdsFolderNamed(root, name) {
  const wanted = fold(name);
  const pending = [root];
  let visited = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const folder = entry.isDirectory();
      if (!folder && !entry.isSymbolicLink()) continue;
      visited += 1;
      if (visited > MAX_NAME_WALK || fold(entry.name) === wanted) return true;
      if (folder) pending.push(join(current, entry.name));
    }
  }
  return false;
}

function listingVerdict(policy, match, candidate, rest, label) {
  const pattern = segmentTokens(rest);
  const globstar = pattern.includes(GLOBSTAR);
  const rel = relative(fold(match.base), fold(candidate)).split(sep).join("/");
  const inside = rel === "" ? LISTING_PROBE : `${rel}/${LISTING_PROBE}`;
  const hits = match.root.exclude.filter((glob) => excludeMatcher(glob).test(inside));
  const listed = [...(rel === "" ? [] : rel.split("/")).map((part) => ({ literal: part })), ...pattern];
  for (const glob of match.root.exclude) {
    if (hits.includes(glob)) continue;
    const { name, reach } = excludedContent(glob);
    if (!intersects(listed, reach)) continue;
    if (globstar && name !== null && !holdsFolderNamed(candidate, name)) continue;
    if (handedOver(policy, match, glob, 0)) continue;
    const refusal = globstar ? `the ** pattern would list names inside a folder excluded by the source; list a narrower folder (${label})` : `excluded by the source (${label})`;
    return hits.length > 0 ? { refusal: `excluded by the source (${label})`, overrides: null } : { refusal, overrides: null };
  }
  return hits.length > 0 ? excludedVerdict(match, rel, hits, label) : null;
}

function checkListing(policy, dir, rest, label) {
  for (const candidate of variants(dir)) {
    for (const blocked of denied(policy)) {
      if (fold(candidate) === fold(blocked) || !within(blocked, candidate)) continue;
      if (reaches(rest, relative(candidate, blocked).split(sep))) return `the pattern would list the hub data folder (${label})`;
    }
    const matches = matchRoots(policy, candidate);
    if (matches.length === 0 || matches.some((match) => match.root.file)) continue;
    const refusal = settle(matches, matches.map((match) => listingVerdict(policy, match, candidate, rest, label)));
    if (refusal !== null) return refusal;
  }
  return null;
}

function checkPattern(policy, pattern, base) {
  const alternatives = expandBraces(pattern);
  if (alternatives === null) return `the pattern has too many alternatives (${pattern})`;
  for (const unclean of alternatives) {
    const alternative = stripTrailing(unclean);
    if (alternative === null) return `unsupported pattern form (${pattern})`;
    const segments = alternative.split(/[\\/]+/).filter(Boolean);
    if (segments.includes("..")) return `patterns cannot leave the sources of this run (${pattern})`;
    for (const segment of segments) {
      const literal = segment.replace(/[*?]/g, "");
      if (OPS_SECRET_SEGMENT.test(segment) || (literal !== "" && OPS_SECRET_NAME.test(literal))) return `secret file or folder (${pattern})`;
    }
    if (GCLOUD_DIR.test(alternative)) return `secret file or folder (${pattern})`;
    const prefix = staticPrefix(alternative);
    const dir = resolve(base, prefix);
    const hit = checkTarget(policy, dir, base, false);
    if (hit) return hit;
    const rest = alternative.slice(prefix.length).split(/[\\/]+/).filter(Boolean);
    if (rest.length === 0) continue;
    const listed = checkListing(policy, dir, rest, pattern);
    if (listed) return listed;
  }
  return null;
}

const HOME_PREFIX = /^~(?=$|[\\/])/;
const MSYS_DRIVE = /^\/([a-zA-Z])(?=$|\/)/;

function expandTarget(raw) {
  const target = expandRaw(raw);
  return target === null ? null : stripTrailing(target);
}

function expandRaw(raw) {
  const target = raw.trim();
  if (HOME_PREFIX.test(target)) return join(homedir(), target.slice(1));
  if (target.startsWith("~") || /[$%]/.test(target)) return null;
  const drive = process.platform === "win32" ? MSYS_DRIVE.exec(target) : null;
  if (drive) return `${drive[1].toUpperCase()}:\\${target.slice(3)}`;
  return target;
}

const FILES_HINT = "; list or search this source with the ops_files tool of ops-hub instead";

const withFilesHint = (tool, reason) => ((tool === "Glob" || tool === "Grep") && /excluded by the source/.test(reason) ? `${reason}${FILES_HINT}` : reason);

function checkPolicy(policy, tool, input, cwd) {
  if (tool.startsWith("mcp__")) return policy.mcp.some((name) => tool.startsWith(`mcp__${name}__`)) ? ALLOW : `MCP server not allowed in this run (${tool})`;
  if (WRITE_TOOLS.has(tool)) return "operations runs are read-only";
  const raws = PATH_KEYS.map((key) => text(input[key])).filter((value) => value.trim() !== "");
  if (raws.length === 0 && SEARCH_TOOLS.has(tool)) raws.push(cwd);
  for (const raw of raws) {
    const target = expandTarget(raw);
    if (target === null) return `unsupported path form (${raw})`;
    const hit = checkTarget(policy, target, cwd, tool === "Grep");
    if (hit) return withFilesHint(tool, hit);
  }
  const listing = expandTarget(text(input.path));
  const base = listing && listing !== "" ? resolve(cwd, listing) : cwd;
  const rawPatterns = [tool === "Glob" ? text(input.pattern) : "", tool === "Grep" ? text(input.glob) : ""].filter((value) => value.trim() !== "");
  for (const raw of rawPatterns) {
    const pattern = expandTarget(raw);
    if (pattern === null) return `unsupported pattern form (${raw})`;
    const hit = checkPattern(policy, pattern, base);
    if (hit) return withFilesHint(tool, hit);
  }
  return null;
}

async function main() {
  let payload;
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    process.exit(0);
  }
  const tool = text(payload.tool_name);
  const input = payload.tool_input && typeof payload.tool_input === "object" ? payload.tool_input : {};
  const allowShell = process.env.HUB_GUARD_SHELL === "1";
  const policy = readPolicy();
  if (policy !== null) guardName = "run";
  if (policy === false) deny("the run guard policy is invalid");

  if (tool === "Read" || tool === "Grep" || tool === "Glob" || tool === "LS" || tool === "NotebookEdit") {
    const hit = checkPaths(input);
    if (hit) deny(hit);
  }
  if (policy) {
    const verdict = checkPolicy(policy, tool, input, text(payload.cwd) || process.cwd());
    if (verdict === ALLOW) process.exit(0);
    if (verdict) deny(verdict);
  }
  if (tool === "Edit" || tool === "Write" || tool === "MultiEdit" || tool === "NotebookEdit") {
    const path = text(input.file_path) || text(input.notebook_path);
    if (SECRET_PATH.test(path) || SECRET_DIR.test(path)) deny(`secret file (${path})`);
    if (CONFIG_WRITE.test(path)) deny(`agent, hook, git or CI configuration files are read-only for shares (${path})`);
    const scope = text(process.env.HUB_WRITE_SCOPE);
    if (scope && !insideScope(path, scope, text(payload.cwd))) deny(`writes are limited to the share artifacts folder (${scope})`);
    const body = [text(input.content), text(input.new_string), ...(Array.isArray(input.edits) ? input.edits.map((edit) => text(edit && edit.new_string)) : [])].join("\n");
    if (body.length > 0) {
      const hit = checkContent(body, "written content");
      if (hit && (SCRIPT_FILE.test(path) || CONFIG_FILE.test(path) || /hub API|secret file|secret value/.test(hit))) deny(hit);
    }
  }
  if (tool === "Bash" || tool === "PowerShell") {
    if (!allowShell) deny("no shell at this trust level");
    const command = text(input.command);
    const hit = checkContent(command, "command");
    if (hit) deny(hit);
    for (const rule of SHELL_ONLY) if (rule.test(command)) deny(`command uses a blocked wrapper or installer (${rule.source.slice(0, 40)})`);
  }
  if (tool === "WebFetch" || tool === "WebSearch") deny("no network access for shares");
  if (tool.startsWith("mcp__")) deny("MCP servers of the owner are not available to shares");
  process.exit(0);
}

main();
