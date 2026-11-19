import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { execPath } from "node:process";
import { build } from "esbuild";

const root = process.cwd();
const sidecar = join(root, "apps", "desktop", "src-tauri", "sidecar");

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

for (const dep of ["better-sqlite3", "bindings", "file-uri-to-path"]) {
  cpSync(join(root, "node_modules", dep), join(sidecar, "node_modules", dep), { recursive: true });
}

copyFileSync(execPath, join(sidecar, "node.exe"));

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
