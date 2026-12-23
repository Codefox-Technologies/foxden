// roll.sh dumps every product's database before it starts a new build. Each dump is a whole database in the clear, so
// the file and its folders belong to the user that rolls and nobody else may read them, whatever that user's umask is.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROLL = fileURLToPath(new URL("../box/roll.sh", import.meta.url));
const mode = (path) => (statSync(path).mode & 0o777).toString(8);

// Linux only: roll.sh runs on a server and uses flock and GNU stat.
test("the dumps a roll takes are readable by their owner alone", { skip: process.platform !== "linux" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "roll-"));
  try {
    const bin = join(dir, "bin");
    for (const d of [bin, join(dir, "env"), join(dir, "snapshots")]) mkdirSync(d);
    chmodSync(join(dir, "snapshots"), 0o755); // as an earlier roll.sh left it
    const stub = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("sudo", '[ "$1" = -n ] && shift; exec "$@"');
    stub("docker", 'case "$1" in exec) head -c 2048 /dev/zero ;; inspect) echo healthy ;; compose) echo id ;; esac');
    writeFileSync(join(dir, "compose.yml"), "");
    writeFileSync(join(dir, ".env"), "SUITE_IMAGE=old\n");
    writeFileSync(join(dir, "env", "a.env"), "DATABASE_URL=postgres://u:p@db:5432/product_a\n");
    const run = spawnSync("bash", ["-c", 'umask 002; exec bash "$0" registry/suite:new', ROLL], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SUITE_DIR: dir },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const [stamp] = readdirSync(join(dir, "snapshots"));
    const taken = join(dir, "snapshots", stamp);
    assert.deepEqual(readdirSync(taken), ["product_a.dump"]);
    assert.equal(statSync(join(taken, "product_a.dump")).size, 2048);
    assert.equal(mode(join(taken, "product_a.dump")), "600");
    assert.equal(mode(taken), "700");
    assert.equal(mode(join(dir, "snapshots")), "700");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
