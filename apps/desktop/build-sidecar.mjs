import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { execPath } from "node:process";
import { build } from "esbuild";

const root = process.cwd();
const sidecar = join(root, "apps", "desktop", "src-tauri", "sidecar");

function packageDir(name, fromDir) {
  const manifest = createRequire(join(fromDir, "package.json")).resolve(`${name}/package.json`);
  return dirname(realpathSync(manifest));
}

const appVersion = JSON.parse(readFileSync(join(root, "apps", "server", "package.json"), "utf8")).version;

rmSync(sidecar, { recursive: true, force: true });
mkdirSync(join(sidecar, "node_modules"), { recursive: true });
mkdirSync(join(sidecar, "scripts"), { recursive: true });
mkdirSync(join(sidecar, "hooks"), { recursive: true });

await build({
  entryPoints: [join(root, "apps", "server", "src", "index.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["better-sqlite3"],
  define: { "import.meta.url": "__cch_import_meta_url", __CCH_APP_VERSION__: JSON.stringify(appVersion) },
  banner: { js: "const __cch_import_meta_url = require('url').pathToFileURL(__filename).href;" },
  outfile: join(sidecar, "server.cjs"),
});

await build({
  entryPoints: [join(root, "apps", "server", "src", "mcp.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  define: { "import.meta.url": "__cch_import_meta_url", __CCH_APP_VERSION__: JSON.stringify(appVersion) },
  banner: { js: "const __cch_import_meta_url = require('url').pathToFileURL(__filename).href;" },
  outfile: join(sidecar, "mcp.cjs"),
});

cpSync(join(root, "apps/server/shell"), join(sidecar, "shell"), { recursive: true });

const nativeModules = {};
nativeModules["better-sqlite3"] = packageDir("better-sqlite3", join(root, "apps", "server"));
nativeModules.bindings = packageDir("bindings", nativeModules["better-sqlite3"]);
nativeModules["file-uri-to-path"] = packageDir("file-uri-to-path", nativeModules.bindings);
for (const [dep, source] of Object.entries(nativeModules)) {
  cpSync(source, join(sidecar, "node_modules", dep), {
    recursive: true,
    dereference: true,
    filter: (path) => !path.startsWith(join(source, "node_modules")),
  });
}
if (!existsSync(join(sidecar, "node_modules", "better-sqlite3", "build", "Release", "better_sqlite3.node"))) {
  throw new Error("better-sqlite3 native binding is missing; its install script did not run");
}

copyFileSync(execPath, join(sidecar, "node.exe"));

const meetingsEngine = join(root, "apps", "meetings-engine");
execFileSync("cargo", ["build", "--release", "--locked", "--target-dir", join(meetingsEngine, "target")], { cwd: meetingsEngine, stdio: "inherit" });
mkdirSync(join(sidecar, "meetings"), { recursive: true });
copyFileSync(join(meetingsEngine, "target", "release", "meetings-engine.exe"), join(sidecar, "meetings", "meetings-engine.exe"));

for (const f of ["focus.ps1", "toast.ps1", "toast-status.ps1"]) {
  copyFileSync(join(root, "apps/server/scripts", f), join(sidecar, "scripts", f));
}
for (const f of ["configure.mjs", "notify.mjs", "guard.mjs", "ops-mcp-launch.mjs", "ops-hub-mcp.mjs", "statusline-cchub.mjs", "codex-notify.mjs", "notify.sh", "find-host-window.ps1"]) {
  copyFileSync(join(root, "apps/server/hooks", f), join(sidecar, "hooks", f));
}

mkdirSync(join(sidecar, "vscode-ext"), { recursive: true });
for (const f of ["extension.js", "package.json", "README.md"]) {
  copyFileSync(join(root, "apps/vscode-ext", f), join(sidecar, "vscode-ext", f));
}

cpSync(join(root, "apps/ui/dist"), join(sidecar, "ui"), { recursive: true });

console.log(`sidecar built at ${sidecar}`);
