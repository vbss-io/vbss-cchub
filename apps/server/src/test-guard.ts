import { userInfo } from "node:os";
import { join, resolve } from "node:path";

const underTest = (env: NodeJS.ProcessEnv, script: string): boolean => Boolean(env.NODE_TEST_CONTEXT) || /\.test\.[cm]?[jt]s$/.test(script);

export function refuseRealDataInTests(dataDir: string, env: NodeJS.ProcessEnv = process.env, script: string = process.argv[1] ?? "", home: string = userInfo().homedir): void {
  if (!underTest(env, script)) return;
  const real = resolve(join(home, ".vbss-cchub")).toLowerCase() === resolve(dataDir).toLowerCase();
  if (!real && (env.HUB_DATA_DIR || env.HUB_HOME)) return;
  throw new Error("A test tried to open the user's database. Import ./helpers/temp-data.js before any src module, or use a sandbox.");
}
