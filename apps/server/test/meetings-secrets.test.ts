import assert from "node:assert/strict";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { tempFolder } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-secrets-");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");
process.env.HUB_PORT = "4398";

const { maskSecrets } = await import("../src/meetings/secrets.js");
const { db } = await import("../src/db.js");

after(() => {
  db.close();
  tmp.remove();
});

describe("maskSecrets", () => {
  for (const line of [
    "DB_PASSWORD=Aurora903x",
    "AWS_SECRET_ACCESS_KEY=Aurora903x/abc+def",
    "API_TOKEN=Aurora903x",
    "senha: Aurora903x",
    "**Senha:** Aurora903x",
    "`password`: `Aurora903x`",
    '"clientSecret": "Aurora903x"',
    "-----BEGIN RSA PRIVATE KEY-----\nAurora903x\ncut here",
    'variable "db_password" {\n  type = string\n  default = "Aurora903x"\n}',
    "Endpoint=sb://x.net/;SharedAccessKeyName=root;SharedAccessKey=Aurora903x/abc=",
    "DefaultEndpointsProtocol=https;AccountName=a;AccountKey=Aurora903x+abc==",
    "Authorization: Bearer Aurora903xAurora903x",
    '"Authorization": "Basic Aurora903x=="',
    "curl -H 'bearer Aurora903x.Aurora903x.sig'",
    "<tr><td>Senha</td><td>Aurora903x</td></tr>",
    "<th>API key</th>\n<td><code>Aurora903x</code></td>",
    "<dt>Client secret</dt><dd>Aurora903x</dd>",
    "<b>password</b>: Aurora903x",
    "- name: DB_PASSWORD\n  # rotated\n  value: Aurora903x",
  ]) {
    it(`hides the value in ${line.split("\n")[0]}`, () => {
      const masked = maskSecrets(`before ${line}`);
      assert.ok(!masked.includes("Aurora903x"), masked);
      assert.ok(masked.includes("[REDACTED]") && masked.startsWith("before"));
    });
  }

  for (const line of [
    "Token: expira em 15 minutos",
    "A senha do cliente muda todo mês.",
    "O secret fica no cofre.",
    "Use tokens: apenas no servidor",
    "<tr><th>Senha</th><th>Responsável</th></tr>",
    "<tr><td>Token</td><td>expira em 15 minutos</td></tr>",
    "The bearer of bad news arrived.",
    'variable "region" {\n  default = "brazilsouth"\n}',
  ]) {
    it(`keeps plain speech: ${line}`, () => assert.equal(maskSecrets(line), line));
  }

  it("stays fast on a long line", () => {
    const started = performance.now();
    maskSecrets("a".repeat(200_000));
    assert.ok(performance.now() - started < 1000);
  });
});
