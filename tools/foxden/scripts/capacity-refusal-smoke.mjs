/** Linux compiled CLI regression. No Docker socket or server is needed.
 * node scripts/capacity-refusal-smoke.mjs /path/to/foxden */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

assert.equal(process.platform, "linux", "run this acceptance check on Linux");
assert.ok(process.argv[2], "supply the compiled Foxden binary");
const binary = resolve(process.argv[2]);
const dir = mkdtempSync(join(tmpdir(), "foxden-capacity-"));
try {
  writeFileSync(join(dir, ".env"), "COMPOSE_PROFILES=updater\nCOMPOSE_FILE=docker-compose.yml:docker-compose.single-bot.yml\n", { mode: 0o600 });
  writeFileSync(join(dir, "docker-compose.yml"), "services: {}\n");
  const snapshot = () => Object.fromEntries(readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name), "utf8")]));
  const before = snapshot();
  // A deliberately empty executable search path also proves this refusal
  // requires no Docker, SSH or other host command before it is returned.
  const run = spawnSync(binary, ["restart", "--product", "arctic", "--install-dir", dir, "--yes", "--json"], {
    env: { PATH: dir, FOXDEN_LOCAL: "1", TERM: "dumb", XDG_CONFIG_HOME: dir }, encoding: "utf8", timeout: 15000,
  });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 3, run.stderr);
  const doc = JSON.parse(run.stdout);
  assert.match(doc.error, /capacity file.*missing/);
  assert.match(JSON.stringify(doc.hints), /matching Foxden release/);
  assert.deepEqual(snapshot(), before, "the refused restart must not rewrite the installation");
  console.log("PASS compiled Linux CLI: missing capacity refuses with exit 3, one JSON document, files unchanged");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
