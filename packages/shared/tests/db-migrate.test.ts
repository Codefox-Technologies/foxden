import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHASSIS_FRAGMENTS } from "../src/db/chassis.mjs";
import { runMigrations } from "../src/db/migrate.mjs";

/**
 * The runner against a fake client. A box moving between a public image and a private one reads the other build's
 * checksum from `checksum-equivalents.json`, and never rewrites a row: a rolled-back image must still read every
 * one.
 */
function fakeSql(rows: Map<string, string>) {
  const ran: string[] = [];
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    if (text.includes("SELECT name, checksum")) {
      return Promise.resolve([...rows].map(([name, checksum]) => ({ name, checksum })));
    }
    if (text.startsWith("UPDATE schema_migrations") || text.startsWith("INSERT INTO schema_migrations")) {
      const [a, b] = values as [string, string];
      if (text.startsWith("UPDATE")) rows.set(b, a);
      else rows.set(a, b);
    }
    return Promise.resolve([]);
  };
  const tx = Object.assign(tag, { unsafe: (body: string) => (ran.push(body), Promise.resolve([])) });
  const sql = Object.assign(tag, {
    begin: (fn: (t: typeof tx) => Promise<void>) => fn(tx),
    end: () => Promise.resolve(),
  });
  return { sql, ran };
}

const dirs: string[] = [];
function migrations(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "migrate-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PRIVATE = "-- From the Example Ltd scoping call\nCREATE TABLE t (id int);\n";
const PUBLIC = "-- From the Acme scoping call\nCREATE TABLE t (id int);\n";
const sha = (body: string) => createHash("sha256").update(body).digest("hex");
const run = (sql: ReturnType<typeof fakeSql>["sql"], dir: string) =>
  runMigrations(sql as unknown as Parameters<typeof runMigrations>[0], dir);
const pair = JSON.stringify({ "0001_t.sql": [sha(PRIVATE), sha(PUBLIC)] });

describe("runMigrations checksums", () => {
  it("records the whole file's sha256, and reads it back", async () => {
    const rows = new Map<string, string>();
    const first = fakeSql(rows);
    await run(first.sql, migrations({ "0001_t.sql": PRIVATE }));
    expect(first.ran).toEqual([PRIVATE]);
    expect(rows.get("0001_t.sql")).toBe(sha(PRIVATE));
    const again = fakeSql(rows);
    await run(again.sql, migrations({ "0001_t.sql": PRIVATE }));
    expect(again.ran).toEqual([]);
  });

  it("accepts the other build's checksum when the pair is listed, and leaves the row as it was", async () => {
    for (const [recorded, file] of [[PUBLIC, PRIVATE], [PRIVATE, PUBLIC]] as const) {
      const rows = new Map([["0001_t.sql", sha(recorded)]]);
      const { sql, ran } = fakeSql(rows);
      await run(sql, migrations({ "0001_t.sql": file, "checksum-equivalents.json": pair }));
      expect(ran).toEqual([]);
      expect(rows.get("0001_t.sql")).toBe(sha(recorded));
    }
  });

  it("refuses the other build's checksum when the pair is not listed", async () => {
    const { sql } = fakeSql(new Map([["0001_t.sql", sha(PUBLIC)]]));
    await expect(run(sql, migrations({ "0001_t.sql": PRIVATE }))).rejects.toThrow(/checksum mismatch/);
  });

  it("still refuses an applied migration that changed, pair or not", async () => {
    const { sql } = fakeSql(new Map([["0001_t.sql", sha(PRIVATE)]]));
    const dir = migrations({ "0001_t.sql": PRIVATE.replace("id int", "id bigint"), "checksum-equivalents.json": pair });
    await expect(run(sql, dir)).rejects.toThrow(/checksum mismatch/);
  });
});

describe("runMigrations and the chassis fragments", () => {
  const BODY = "CREATE TABLE things (id int);\n\\chassis suite_event_outbox@1\n";

  it("runs the fragment in place of its line and records the file's own checksum", async () => {
    const rows = new Map<string, string>();
    const { sql, ran } = fakeSql(rows);
    await run(sql, migrations({ "0001_t.sql": BODY }));
    expect(ran).toEqual([`CREATE TABLE things (id int);\n${CHASSIS_FRAGMENTS["suite_event_outbox@1"].trim()}\n`]);
    expect(rows.get("0001_t.sql")).toBe(sha(BODY));
  });

  it("refuses an unknown fragment before it starts that file", async () => {
    const rows = new Map<string, string>();
    const { sql, ran } = fakeSql(rows);
    await expect(
      run(sql, migrations({ "0001_a.sql": PRIVATE, "0002_b.sql": "\\chassis job_outbox@9\n" })),
    ).rejects.toThrow(/0002_b\.sql: unknown chassis fragment "job_outbox@9"/);
    expect(ran).toEqual([PRIVATE]);
    expect(rows.has("0002_b.sql")).toBe(false);
  });
});
