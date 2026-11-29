import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./pg";

// The one-shot move of a box's SQLite file into Postgres (scripts/sqlite-import.mjs,
// run by scripts/migrate.mjs on the first boot of the Postgres build). What it
// promises: every row arrives, or none do and the boot fails; the file is only
// read; it runs once; it never merges into a database that already has data.

vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();
const db = await import("../lib/db");
const { migrate } = await import("../scripts/migrate.mjs");
// The app's pool reads counts as numbers; the entrypoint's plain pool does
// not. Migrate through a plain one, as docker-entrypoint.sh does, so a
// comparison that only works under the app's type parsing fails here.
const { default: postgres } = await import("postgres");
const bare = postgres(testDb.url, { max: 1, onnotice: () => {} });
const sql = db.getDb()!;

const dir = mkdtempSync(join(tmpdir(), "arctic-sqlite-import-"));
const FEATURES = { ARCTIC_FEATURES: "sidecar,agent-assist" }; // brand-moment deliberately off
const quiet = () => {};

afterAll(async () => {
  await bare.end();
  await testDb.drop();
  rmSync(dir, { recursive: true, force: true });
});

/** Every table in the public schema, emptied, and the import marker gone. */
async function resetPostgres() {
  await sql`drop schema public cascade`;
  await sql`create schema public`;
}
beforeEach(resetPostgres);

const meetingDoc = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  orgId: "org_acme_com",
  createdBy: "usr_1",
  title: `Pricing review ${id}`,
  platform: "google_meet",
  meetingUrl: `https://meet.google.com/${id}`,
  botId: `bot_${id}`,
  startedAt: "2026-09-20T10:00:00.000Z",
  durationSec: 1800,
  status: "done",
  participants: ["Jane Doe"],
  invitedAttendees: [{ email: "jane@acme.com", displayName: "Jane Doe" }],
  rawNotes: "follow up on the renewal",
  enhancedNotes: null,
  summary: { tldr: "They want annual billing", topics: ["billing"] },
  transcript: [],
  ...over,
});

/** A SQLite file shaped exactly like the last SQLite build left it. */
function sqliteFixture(name: string, fill?: (lite: Database.Database) => void): string {
  const path = join(dir, `${name}.db`);
  const lite = new Database(path);
  lite.exec(readFileSync(join(process.cwd(), "tests", "fixtures", "sqlite-schema-final.sql"), "utf8"));
  lite.prepare(`insert into schema_migrations (version) values (?)`).run("2026-07-27-transcript-out-of-json-doc");
  lite.prepare(`insert into organizations (id, domain, name) values ('org_acme_com', 'acme.com', 'Acme')`).run();
  lite
    .prepare(`insert into users (id, email, name, org_id, role) values ('usr_1', 'mo@acme.com', 'Mo', 'org_acme_com', 'admin')`)
    .run();
  const meeting = lite.prepare(
    `insert into meetings (id, bot_id, status, started_at, org_id, created_by, visibility, data)
     values (?, ?, 'done', ?, 'org_acme_com', 'usr_1', 'org', ?)`,
  );
  for (const id of ["m1", "m2", "m3"]) {
    const doc = meetingDoc(id);
    meeting.run(id, doc.botId, doc.startedAt, JSON.stringify(doc));
  }
  const seg = lite.prepare(
    `insert into transcript_segments (meeting_id, seg_id, t, t_end, speaker, speaker_id, text, key_id)
     values (?, ?, ?, ?, ?, ?, ?, 'plain')`,
  );
  for (let i = 0; i < 1200; i++) seg.run("m1", `s${i}`, i, i + 0.5, "Jane", "meet:1", `renewal line ${i}`);
  // Gaps in the rowids, as deletes leave them: seq must keep each row's own.
  lite.prepare(`delete from transcript_segments where seg_id in ('s3', 's500')`).run();
  seg.run("m2", "late", 0, null, null, null, "annual billing please");
  lite
    .prepare(`insert into meeting_chat_messages (meeting_id, msg_id, t, at, sender, text) values ('m1', 'c1', 4, '2026-09-20T10:00:04.000Z', 'Jane', 'see https://acme.com/quote')`)
    .run();
  lite.prepare(`insert into transcript_redactions (meeting_id, seg_id) values ('m1', 's3')`).run();
  lite
    .prepare(`update mcp_directive_cursor set cursor = '00000000000000000042', updated_at = 1758000000 where id = 'singleton'`)
    .run();
  lite
    .prepare(`insert into mcp_call_out (id, payload, created_at, posted_at, attempts) values ('e1', '{"tool":"search"}', 1758000000, null, 2)`)
    .run();
  lite
    .prepare(`insert into sidecar_sessions (meeting_id, org_id, enabled, status, last_analyzed_seq, state) values ('m1', 'org_acme_com', 1, 'ready', 1200, '{}')`)
    .run();
  // A feature switched off since its rows were written still has rows.
  lite
    .prepare(`insert into sidecar_brand_moments (meeting_id, org_id, status, media, media_bytes) values ('m1', 'org_acme_com', 'ready', ?, 4)`)
    .run(Buffer.from([0, 1, 2, 255]));
  fill?.(lite);
  lite.close();
  return path;
}

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("the SQLite → Postgres import", () => {
  it("does nothing on a fresh install with no SQLite file", async () => {
    await migrate(bare, { env: FEATURES, sqlitePath: join(dir, "absent.db"), log: quiet });
    const [row] = await sql`select count(*) as n from meetings`;
    expect(row.n).toBe(0);
    const [org] = await sql`select id from organizations`;
    expect(org.id).toBe("org_codefox_ai");
  });

  it("copies every row, keeps transcript order, and leaves the file untouched", async () => {
    const file = sqliteFixture("full");
    const before = sha(file);
    const log: string[] = [];
    await migrate(bare, { env: FEATURES, sqlitePath: file, log: (m: string) => log.push(m) });

    expect(sha(file)).toBe(before);
    const counts = Object.fromEntries(
      (
        await sql<{ t: string; n: number }[]>`
          select 'meetings' t, count(*) n from meetings union all
          select 'segments', count(*) from transcript_segments union all
          select 'chat', count(*) from meeting_chat_messages union all
          select 'redactions', count(*) from transcript_redactions union all
          select 'users', count(*) from users union all
          select 'outbox', count(*) from mcp_call_out union all
          select 'sidecar', count(*) from sidecar_sessions union all
          select 'brand', count(*) from sidecar_brand_moments`
      ).map((r) => [r.t, r.n]),
    );
    expect(counts).toEqual({
      meetings: 3, segments: 1199, chat: 1, redactions: 1, users: 1, outbox: 1, sidecar: 1, brand: 1,
    });

    // The document arrives as the same JSON, now jsonb.
    const [m1] = await sql`select data from meetings where id = 'm1'`;
    expect(m1.data).toEqual(meetingDoc("m1"));
    // seq is the old rowid, gaps included, and new rows continue after it.
    const seqs = await sql<{ seg_id: string; seq: number }[]>`
      select seg_id, seq from transcript_segments where seg_id in ('s0', 's4', 'late') order by seq`;
    expect(seqs).toEqual([
      { seg_id: "s0", seq: 1 },
      { seg_id: "s4", seq: 5 },
      { seg_id: "late", seq: 1201 },
    ]);
    const [next] = await sql`
      insert into transcript_segments (meeting_id, seg_id, text) values ('m3', 'new', 'x') returning seq`;
    expect(next.seq).toBe(1202);
    // Seeded rows are replaced by the file's, not duplicated.
    const [cursor] = await sql`select cursor from mcp_directive_cursor`;
    expect(cursor.cursor).toBe("00000000000000000042");
    const [brand] = await sql`select media from sidecar_brand_moments`;
    expect([...brand.media]).toEqual([0, 1, 2, 255]);
    // Search columns are built from the rows as they land.
    const found = await sql`select id from meetings where search_tsv @@ arctic_search_query('annual billing') order by id`;
    expect(found.map((r) => r.id)).toEqual(["m1", "m2", "m3"]);
    const chat = await sql`select msg_id from meeting_chat_messages where search_tsv @@ arctic_search_query('acme quote')`;
    expect(chat).toHaveLength(1);

    const [marker] = await sql`select 1 from schema_migrations where version = 'sqlite-import'`;
    expect(marker).toBeDefined();
    expect(log.some((line) => line.includes("left in place as the rollback copy"))).toBe(true);
  });

  it("hands the app readable meetings, and the transcript sweep fills the blind index", async () => {
    await migrate(bare, { env: FEATURES, sqlitePath: sqliteFixture("app"), log: quiet });
    const m = await db.getMeetingById("m1");
    expect(m?.transcript).toHaveLength(1198);
    expect(m?.transcript[0]).toMatchObject({ id: "s0", text: "renewal line 0", speaker: "Jane", tEnd: 0.5 });
    expect(m?.chatMessages?.[0]?.text).toBe("see https://acme.com/quote");

    const [unindexed] = await sql`select count(*) as n from transcript_segments where bi_terms is null`;
    expect(unindexed.n).toBe(1199);
    for (;;) if (!(await db.sealTranscriptBatch()).more) break;
    const [left] = await sql`select count(*) as n from transcript_segments where bi_terms is null`;
    expect(left.n).toBe(0);
  });

  it("runs once: a second boot skips it", async () => {
    const file = sqliteFixture("twice");
    await migrate(bare, { env: FEATURES, sqlitePath: file, log: quiet });
    const log: string[] = [];
    await migrate(bare, { env: FEATURES, sqlitePath: file, log: (m: string) => log.push(m) });
    expect(log.some((line) => line.includes("already imported"))).toBe(true);
    const [row] = await sql`select count(*) as n from meetings`;
    expect(row.n).toBe(3);
  });

  it("refuses to merge the file into a database that already has meetings", async () => {
    await migrate(bare, { env: FEATURES, sqlitePath: undefined, log: quiet });
    await sql`insert into meetings (id, status, data) values ('pg_only', 'done', '{}')`;
    await expect(
      migrate(bare, { env: FEATURES, sqlitePath: sqliteFixture("merge"), log: quiet }),
    ).rejects.toThrow(/Refusing to merge/);
    const rows = await sql`select id from meetings`;
    expect(rows.map((r) => r.id)).toEqual(["pg_only"]);
  });

  it("rolls everything back when one row cannot be carried", async () => {
    const file = sqliteFixture("bad-row", (lite) => {
      // jsonb cannot hold a NUL character; the last meeting fails mid-import.
      lite
        .prepare(`insert into meetings (id, status, started_at, org_id, data) values ('bad', 'done', '2026-09-21T00:00:00.000Z', 'org_acme_com', ?)`)
        .run(JSON.stringify({ title: "nul \u0000 here" }));
    });
    await expect(migrate(bare, { env: FEATURES, sqlitePath: file, log: quiet })).rejects.toThrow();
    for (const table of ["meetings", "transcript_segments", "users", "organizations"]) {
      const [row] = await sql`select count(*) as n from ${sql(table)}`;
      expect({ table, n: row.n }).toEqual({ table, n: 0 });
    }
    const [marker] = await sql`select 1 from schema_migrations where version = 'sqlite-import'`;
    expect(marker).toBeUndefined();
  });

  it("refuses a file last opened by a build that kept transcripts in the document", async () => {
    const file = sqliteFixture("old", (lite) => lite.prepare(`delete from schema_migrations`).run());
    await expect(migrate(bare, { env: FEATURES, sqlitePath: file, log: quiet })).rejects.toThrow(
      /older than 28 Jul 2026/,
    );
  });

  it("refuses a file with a table it does not know how to carry", async () => {
    const file = sqliteFixture("unknown", (lite) => lite.exec(`create table notes_v2 (id text primary key)`));
    await expect(migrate(bare, { env: FEATURES, sqlitePath: file, log: quiet })).rejects.toThrow(/notes_v2/);
  });

  it("names orphaned rows instead of failing on a foreign key halfway", async () => {
    const file = sqliteFixture("orphan", (lite) => {
      lite.pragma("foreign_keys = OFF");
      lite.prepare(`insert into transcript_segments (meeting_id, seg_id, text) values ('gone', 'x', 'y')`).run();
    });
    await expect(migrate(bare, { env: FEATURES, sqlitePath: file, log: quiet })).rejects.toThrow(
      /transcript_segments -> meetings/,
    );
  });
});

describe("scripts/migrate.mjs as the entrypoint runs it", () => {
  it("refuses to start without DATABASE_URL, so an old compose file rolls back instead of running on memory", () => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", DATABASE_URL: "", ALLOW_MEMORY_DB: "" };
    let status = 0;
    let stderr = "";
    try {
      execFileSync(process.execPath, ["scripts/migrate.mjs"], { cwd: process.cwd(), env, stdio: "pipe" });
    } catch (err) {
      status = (err as { status: number }).status;
      stderr = String((err as { stderr: Buffer }).stderr);
    }
    expect(status).toBe(1);
    expect(stderr).toMatch(/stores its data in Postgres/);
  });
});
