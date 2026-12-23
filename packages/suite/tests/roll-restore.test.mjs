// A roll that fails puts back the databases the new build had migrated, and nobody could reach that build. Run against a real Postgres (the machine's own binaries); Docker is a stub that runs what it is given here.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROLL = fileURLToPath(new URL("../box/roll.sh", import.meta.url));
const PG_ROOT = "/usr/lib/postgresql";
const PG_BIN = existsSync(PG_ROOT)
  ? readdirSync(PG_ROOT).filter((v) => Number(v) >= 16).sort().map((v) => join(PG_ROOT, v, "bin")).filter((d) => existsSync(join(d, "initdb"))).at(-1)
  : undefined;
// Linux with Postgres 16 or later installed (Debian's layout, which GitHub's runners have): roll.sh runs on a server.
const skip = process.platform !== "linux" || !PG_BIN ? "needs Linux and Postgres 16 or later" : false;

let root, data, sock;
// initdb refuses root: as root, the server runs as the `postgres` user the package made.
const asServer = (cmd, args) =>
  process.getuid() === 0 ? execFileSync("runuser", ["-u", "postgres", "--", cmd, ...args]) : execFileSync(cmd, args);
const psql = (db, sql) =>
  execFileSync(join(PG_BIN, "psql"), ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-h", sock, "-U", "postgres", "-d", db], { input: sql, encoding: "utf8" }).trim();

before(() => {
  if (skip) return;
  root = mkdtempSync(join(tmpdir(), "roll-pg-"));
  chmodSync(root, 0o755);
  data = join(root, "data");
  sock = join(root, "sock");
  for (const d of [data, sock]) mkdirSync(d);
  if (process.getuid() === 0) execFileSync("chown", ["postgres", data, sock]);
  asServer(join(PG_BIN, "initdb"), ["-D", data, "-U", "postgres", "-A", "trust", "--locale=C.UTF-8"]);
  asServer(join(PG_BIN, "pg_ctl"), ["-D", data, "-w", "-l", join(data, "log"), "-o", `-c listen_addresses= -k ${sock} -c fsync=off`, "start"]);
});
after(() => {
  if (skip) return;
  try {
    asServer(join(PG_BIN, "pg_ctl"), ["-D", data, "-m", "immediate", "stop"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

let dir;
beforeEach(() => {
  if (skip) return;
  dir = mkdtempSync(join(root, "box-"));
  for (const db of ["product_a", "product_b"]) {
    psql("postgres", `DROP DATABASE IF EXISTS ${db} WITH (FORCE);`);
    psql("postgres", `SELECT 'CREATE ROLE ${db}_owner LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${db}_owner') \\gexec`);
    psql("postgres", `SELECT 'CREATE ROLE ${db}_app LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${db}_app') \\gexec`);
    psql("postgres", `CREATE DATABASE ${db} OWNER ${db}_owner TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'C';`);
    psql(db, `CREATE EXTENSION pg_trgm;
      SET ROLE ${db}_owner;
      CREATE TABLE schema_migrations (name text PRIMARY KEY);
      INSERT INTO schema_migrations VALUES ('0001');
      CREATE TABLE people (id int PRIMARY KEY, name text NOT NULL);
      CREATE INDEX ON people USING gin (name gin_trgm_ops);
      GRANT SELECT ON people TO ${db}_app;
      INSERT INTO people VALUES (1, 'before');`);
  }
  const bin = join(dir, "bin");
  for (const d of [bin, join(dir, "env"), join(dir, "snapshots")]) mkdirSync(d);
  const stub = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub("sudo", '[ "$1" = -n ] && shift; exec "$@"');
  stub("sleep", ":");
  // `up` with the new image migrates product_a; a worker of each product writes a row.
  writeFileSync(
    join(dir, "new-build.sql"),
    `\\c product_a
     ALTER TABLE people RENAME COLUMN name TO full_name;
     INSERT INTO schema_migrations VALUES ('0002');
     INSERT INTO people VALUES (2, 'by a worker');
     \\c product_b
     INSERT INTO people VALUES (2, 'by a worker');`,
  );
  stub(
    "docker",
    `export PATH="${PG_BIN}:$PATH" PGHOST="${sock}" POSTGRES_USER=postgres
echo "$*\${COMPOSE_FILE:+ files=$COMPOSE_FILE}" | head -1 | cut -c1-90 >> "${dir}/calls"
case "$1" in
  exec)
    shift; [ "$1" = -i ] && shift; shift
    # The new build's status: product_a keeps failing, so the roll must not wait its fifteen minutes out.
    case "$*" in *foxden-suite/images*) printf '%b' "$OLD_BUILD"; exit 0 ;; esac
    [ "$1" != node ] || { echo "keeps failing: product_a"; exit 0; }
    case "$*" in *pg_dump*) [ -z "$BREAK_DUMP" ] || exit 1 ;; esac
    case "$*" in *"exec pg_restore"*) [ -z "$BREAK_RESTORE" ] || exit 1 ;; esac
    exec "$@" ;;
  run) printf '%b' "$NEW_BUILD" ;;
  inspect) [ -z "$NEW_IS_HEALTHY" ] && grep -q new "${dir}/.env" && echo unhealthy || echo healthy ;;
  compose)
    case "$2" in
      ps) echo id ;;
      up) ! grep -q new "${dir}/.env" || psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres -f "${dir}/new-build.sql" ;;
    esac ;;
esac`,
  );
  writeFileSync(join(dir, "compose.yml"), "");
  writeFileSync(join(dir, ".env"), "SUITE_IMAGE=registry/suite:old\n");
  // Two programs on one database: it is dumped, and put back, once.
  for (const [file, db] of [["a", "product_a"], ["a-worker", "product_a"], ["b", "product_b"]])
    writeFileSync(join(dir, "env", `${file}.env`), `DATABASE_URL=postgres://${db}_app:p@db:5432/${db}\n`);
});

const roll = (env = {}) =>
  spawnSync("bash", [ROLL, "registry/suite:new"], {
    env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, SUITE_DIR: dir, ...env },
    encoding: "utf8",
  });
const leftovers = () => psql("postgres", "SELECT datname FROM pg_database WHERE datname LIKE 'product%' ORDER BY 1").split("\n");

test("a failed roll puts back the database it migrated, and only that one", { skip }, () => {
  // Another container on the box holds a session on it, as Fennec's own worker may.
  const other = spawn(join(PG_BIN, "psql"), ["-h", sock, "-U", "postgres", "-d", "product_a", "-c", "SELECT pg_sleep(60)"], { stdio: "ignore" });
  const run = roll();
  other.kill();
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(psql("product_a", "SELECT id, name FROM people"), "1|before", run.stderr);
  assert.equal(psql("product_a", "SELECT string_agg(name, ',') FROM schema_migrations"), "0001");
  // product_b was not migrated, so it stays as it is.
  assert.equal(psql("product_b", "SELECT string_agg(name, ',' ORDER BY id) FROM people"), "before,by a worker");
  // Made as it was: owner, locale, extension, the runtime login's grant, and closed to every other login.
  assert.equal(psql("postgres", "SELECT pg_get_userbyid(datdba), datcollate, datallowconn FROM pg_database WHERE datname = 'product_a'"), "product_a_owner|C|t");
  assert.equal(psql("product_a", "SELECT count(*) FROM pg_extension WHERE extname = 'pg_trgm'"), "1");
  assert.equal(psql("product_a", "SELECT has_table_privilege('product_a_app', 'people', 'SELECT')"), "t");
  assert.equal(psql("postgres", "SELECT has_database_privilege('product_b_app', 'product_a', 'CONNECT')"), "f");
  assert.deepEqual(leftovers(), ["product_a", "product_b"]);
  // Stopped before the first dump, no port on the new build, and the old build back with its ports.
  const calls = readFileSync(join(dir, "calls"), "utf8").split("\n").filter((c) => /^compose (stop|up)|pg_dump/.test(c));
  assert.deepEqual(calls.map((c) => (c.includes("pg_dump") ? "dump" : c)), [
    "compose stop suite",
    "dump",
    "dump",
    "compose up -d --remove-orphans suite files=compose.yml:held.yml",
    "compose stop suite files=compose.yml:held.yml",
    "compose up -d suite",
  ]);
  assert.match(readFileSync(join(dir, ".env"), "utf8"), /SUITE_IMAGE=registry\/suite:old/);
});

test("a database that cannot be put back stays as it is, and the roll says so", { skip }, () => {
  const run = roll({ BREAK_RESTORE: "1" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /product_a: could NOT be put back/);
  assert.equal(psql("product_a", "SELECT string_agg(full_name, ',' ORDER BY id) FROM people"), "before,by a worker");
  assert.deepEqual(leftovers(), ["product_a", "product_b"]);
});

const steps = () =>
  readFileSync(join(dir, "calls"), "utf8").split("\n").filter((c) => /^compose (stop|up)|pg_dump/.test(c)).map((c) => (c.includes("pg_dump") ? "dump" : c));

test("a build that migrates nothing replaces the old one at once: no dump, no stop, no second start", { skip }, () => {
  const same = "a one\\nb two\\n";
  const run = roll({ OLD_BUILD: same, NEW_BUILD: same, NEW_IS_HEALTHY: "1" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(steps(), ["compose up -d --remove-orphans suite"]);
  assert.deepEqual(readdirSync(join(dir, "snapshots")), []);
  assert.match(readFileSync(join(dir, ".env"), "utf8"), /SUITE_IMAGE=registry\/suite:new/);
});

test("only the database a build migrates is dumped, and a failed roll puts it back", { skip }, () => {
  // a-worker has no fingerprint of its own: it is a program of a.
  const run = roll({ OLD_BUILD: "a one\\nb two\\n", NEW_BUILD: "a other\\nb two\\n" });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const [stamp] = readdirSync(join(dir, "snapshots"));
  assert.deepEqual(readdirSync(join(dir, "snapshots", stamp)), ["product_a.dump"]);
  assert.equal(psql("product_a", "SELECT id, name FROM people"), "1|before", run.stderr);
  assert.equal(psql("product_b", "SELECT string_agg(name, ',' ORDER BY id) FROM people"), "before,by a worker");
});

test("a build not known for certain is dumped: no fingerprint in one image, or a product with no migration files found", { skip }, () => {
  for (const [OLD_BUILD, NEW_BUILD] of [["", "a one\\nb two\\n"], ["a one\\nb two\\n", ""], ["a none\\nb none\\n", "a none\\nb none\\n"]]) {
    rmSync(join(dir, "calls"), { force: true });
    writeFileSync(join(dir, ".env"), "SUITE_IMAGE=registry/suite:old\n");
    const run = roll({ OLD_BUILD, NEW_BUILD });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.deepEqual(steps().slice(0, 3), ["compose stop suite", "dump", "dump"], `${OLD_BUILD} / ${NEW_BUILD}`);
  }
});

test("a failed roll that dumped nothing starts the old build, and names a database that was migrated after all", { skip }, () => {
  const same = "a one\\nb two\\n";
  const run = roll({ OLD_BUILD: same, NEW_BUILD: same });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /product_a: migrated though its migration files had not changed/);
  assert.doesNotMatch(run.stderr, /product_b/);
  assert.match(readFileSync(join(dir, ".env"), "utf8"), /SUITE_IMAGE=registry\/suite:old/);
  assert.equal(steps().at(-1), "compose up -d suite");
});

test("a database that is not there stops the roll before anything is closed", { skip }, () => {
  writeFileSync(join(dir, "env", "c.env"), "DATABASE_URL=postgres://x:p@db:5432/product_c\n");
  const run = roll();
  assert.equal(run.status, 1);
  assert.match(run.stderr, /could not read product_c's migrations; nothing changed/);
  assert.deepEqual(steps(), []);
});

test("a dump that fails starts the old build again and changes nothing", { skip }, () => {
  const run = roll({ BREAK_DUMP: "1" });
  assert.equal(run.status, 1);
  assert.match(readFileSync(join(dir, "calls"), "utf8"), /compose up -d suite\n$/);
  assert.match(readFileSync(join(dir, ".env"), "utf8"), /SUITE_IMAGE=registry\/suite:old/);
  assert.equal(psql("product_a", "SELECT id, name FROM people"), "1|before");
});
