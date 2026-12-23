// The suite image is made of layers that do not depend on each other, so a build in which one product changed handles
// that product alone (../Dockerfile, "From here on, only `COPY --link`"), and carries what box/roll.sh reads.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { migrationsFingerprint } from "../build.mjs";

const lines = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8")
  .replace(/^#.*\n/gm, "")
  .replace(/\\\n/g, " ")
  .split("\n")
  .filter(Boolean);
const stage = (name) => {
  const from = lines.findIndex((l) => l.startsWith("FROM ") && l.endsWith(` AS ${name}`));
  const next = lines.findIndex((l, i) => i > from && l.startsWith("FROM "));
  return lines.slice(from + 1, next === -1 ? undefined : next);
};

test("nothing above the products makes a build download them all", () => {
  const suite = stage("suite");
  assert.ok(suite.length > 10);
  for (const line of suite) assert.match(line, /^(COPY --link |ARG |ENV |LABEL |EXPOSE |HEALTHCHECK |ENTRYPOINT |CMD )/, line);
});

test("every product's tree has its own user's uid, and /srv is root's after the last of them", () => {
  const uids = Object.fromEntries([...stage("root").join("\n").matchAll(/\b([a-z]+):(104\d\d)\b/g)].map((m) => [m[1], m[2]]));
  const trees = stage("suite").flatMap((l) => {
    const m = /^COPY --link --from=(\w+) +--chown=(\d+):(\d+) \S+ (\S+)$/.exec(l);
    return m ? [m.slice(1)] : [];
  });
  const srv = trees.pop();
  assert.deepEqual(srv, ["runtime", "0", "0", "/srv"]);
  assert.deepEqual(trees.map(([name]) => name).sort(), Object.keys(uids).sort());
  for (const [name, uid, gid] of trees) assert.deepEqual([uid, gid], [uids[name], uids[name]], name);
});

test("the migrations' fingerprint moves with a migration, and with nothing else", () => {
  const root = mkdtempSync(join(tmpdir(), "suite-image-"));
  const write = (path, text) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  try {
    write("server.js", "1");
    write("node_modules/some-package/schema.sql", "x");
    assert.equal(migrationsFingerprint(root), "none");
    write("lib/db/migrations/0001_a.sql", "a");
    const one = migrationsFingerprint(root);
    write("server.js", "2");
    write("node_modules/some-package/schema.sql", "y");
    assert.equal(migrationsFingerprint(root), one);
    write("lib/db/migrations/0002_b.sql", "b");
    const two = migrationsFingerprint(root);
    write("lib/db/migrations/0002_b.sql", "c");
    assert.equal(new Set([one, two, migrationsFingerprint(root)]).size, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
