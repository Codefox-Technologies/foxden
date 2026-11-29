/**
 * 0044 and 0045 change no room's behaviour (rooms redesign plan §3, §10). Two proofs, against the database:
 *
 * 1. **Every item's view, per invitee and per gate state, is what it was before.** An Apex-shaped room (the
 *    old data room's Apex, moved in: a home, five items, two gated, the gated deck with its locked cut, one
 *    deal-document step that opens it for everyone) and a demo-shaped room (one accept-terms step and one
 *    gated item with a shorter cut) are seeded, and every item's view for each invitee is compared with
 *    `fixtures/migration-0044-views.json`, which the base commit's code (5c3f93155, before 0044) wrote for
 *    the same worlds. An item a migration leaves on "opens after every step" (`opens_after_step_id` NULL)
 *    must open exactly when it did.
 * 2. **The migrations rewrite no row.** A scratch database is migrated to 0043 and given these rooms' rows
 *    (every column 0043 has), checksummed, migrated through 0045, and checksummed again: `visits`,
 *    `visit_items`, `visit_pages`, `room_events` and `data_room_ledger` are identical, and so is every other
 *    table's every row on the columns it had before.
 *
 * `UPDATE_MIGRATION_GOLDEN=1` writes the fixture instead of comparing; it was written once, on the base
 * commit, and is never rewritten by later code.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { and, eq, inArray } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { gateStates, gateSteps, invitees, pages, rooms, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { importDataRoom, readDataRoomMap, readOldDatabase } from "@/lib/import/data-room";
import { tokenHash } from "@/lib/rooms/aliases";
import { roomCall } from "@/lib/rooms/visits/ingest";
import { FIXTURE_DIR, seedDataRoomWorld, MAP_PATH } from "@/lib/test/data-room";
import { seedGateWorld } from "@/lib/test/gate";
import { addStep } from "./gate/manage";
import { acceptTermsAs } from "./gate/visit";
import { itemView, liveItems, type ItemView } from "./deliver";
import { invite } from "./invitees";
import { roomById, sourceSpaceIds, type RoomRow } from "./rooms";

vi.hoisted(() => {
  process.env.LIBRARY_FENNEC_SECRET = "library-fennec-pair-secret-for-the-migration-proof-0123";
  process.env.FENNEC_ORIGIN = "https://crm.migration-0044.test";
});

const GOLDEN = path.join(process.cwd(), "lib/rooms/fixtures/migration-0044-views.json");
const db = () => getDb();

/** A view without its ids: what it serves, by name, so two seeded worlds compare. */
async function described(view: ItemView): Promise<Record<string, unknown>> {
  const base = { state: view.state };
  if (view.state !== "open") return base;
  const [page] = await db().select({ title: pages.title }).from(pages).where(eq(pages.id, view.page.id));
  const [version] = await db().select({ number: versions.number }).from(versions).where(eq(versions.id, view.version.id));
  return { ...base, cut: view.cut, page: page?.title, kind: view.page.kind, version: version?.number };
}

async function viewsOf(room: RoomRow): Promise<Record<string, Record<string, unknown>>> {
  const people = await db().select().from(invitees).where(eq(invitees.roomId, room.id)).orderBy(invitees.email);
  const items = await liveItems(db(), room);
  const sources = await sourceSpaceIds(db(), room);
  const out: Record<string, Record<string, unknown>> = {};
  for (const p of people) {
    const row: Record<string, unknown> = {};
    for (const item of items) row[item.slug] = await described(await itemView(db(), room, { id: p.id, email: p.email }, item, sources));
    out[p.email] = row;
  }
  return out;
}

/** The one state a deal-document step that opens for everyone keeps: confirmed now, so nothing asks Fennec. */
async function dealState(room: RoomRow, stepId: string, done: boolean | null): Promise<void> {
  await db().delete(gateStates).where(eq(gateStates.stepId, stepId));
  if (done === null) return;
  const now = new Date();
  await db().insert(gateStates).values({ id: newId("gss"), organisationId: room.organisationId, roomId: room.id, stepId, inviteeId: null, done, why: done ? "signed (paper completed)" : "not signed", sourceAt: now, confirmedAt: now });
}

const results: Record<string, unknown> = {};

beforeAll(async () => {
  // Apex, as the old data room's Apex moved in, on a deal, behind its NDA.
  const map = await readDataRoomMap(MAP_PATH);
  const w = await seedDataRoomWorld({ ...map, rooms: { apex: map.rooms.apex! } });
  const apexId = w.rooms.apex!;
  await db().update(rooms).set({ fennecDealId: "dl_migration_proof" }).where(eq(rooms.id, apexId));
  await invite(db(), w.owner, apexId, { name: "Willem de Klerk", email: "willem@apex.test", company: "Apex Rigging", send: false });
  await invite(db(), w.owner, apexId, { name: "Zia Naidoo", email: "zia@apex.test", company: "Apex Rigging", send: false });
  let apex = (await roomById(db(), apexId))!;
  results["apex: no steps"] = await viewsOf(apex);
  const nda = await addStep(db(), w.owner, apexId, "deal-document", { kind: "nda", opensFor: "everyone" });
  apex = (await roomById(db(), apexId))!;
  await dealState(apex, nda, true);
  results["apex: the NDA signed"] = await viewsOf(apex);
  await dealState(apex, nda, false);
  results["apex: the NDA not signed"] = await viewsOf(apex);
  await db().update(gateSteps).set({ removedAt: new Date(), removedBy: w.owner.id }).where(eq(gateSteps.id, nda));
  results["apex: the step removed"] = await viewsOf(apex);

  // The demo room: one accept-terms step, one gated item with a shorter cut; one invitee accepted, one not.
  const g = await seedGateWorld();
  const terms = await addStep(db(), g.owner, g.room.id, "accept-terms", { pageId: g.terms, version: "", statement: "", askAgain: "on" });
  results["demo: nobody accepted"] = await viewsOf(g.room);
  const [a] = await db().select().from(invitees).where(and(eq(invitees.roomId, g.room.id), eq(invitees.id, g.a.id)));
  await acceptTermsAs(db(), { room: g.room, invitee: a!, visit: null }, terms, { name: a!.name, agreed: true });
  results["demo: one accepted"] = await viewsOf(g.room);
});

describe("0044: every item opens as it did", () => {
  it("each view, per invitee and per gate state, is the one the base commit's code gave", async () => {
    if (process.env.UPDATE_MIGRATION_GOLDEN === "1") {
      writeFileSync(GOLDEN, `${JSON.stringify(results, null, 2)}\n`);
      return;
    }
    expect(existsSync(GOLDEN)).toBe(true);
    expect(results).toEqual(JSON.parse(readFileSync(GOLDEN, "utf8")));
  });
});

describe("0044 and 0045 rewrite no row", () => {
  const MIGRATIONS = path.join(process.cwd(), "lib/db/migrations");
  const SCRATCH = "library_migration_0044_test";
  const scratchUrl = () => Object.assign(new URL(process.env.DATABASE_URL!), { pathname: `/${SCRATCH}` }).toString();
  const quiet = { max: 1, onnotice: () => {} };
  let dir: string;

  /** Every table's rows on these columns, counted and hashed (each row as text, in order). */
  async function sums(sql: postgres.Sql, columns: Map<string, string[]>): Promise<Record<string, { rows: number; md5: string }>> {
    const out: Record<string, { rows: number; md5: string }> = {};
    for (const [t, cols] of columns) {
      const [r] = await sql.unsafe(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '')) AS h FROM (SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM "${t}") x`);
      out[t] = { rows: r!.n as number, md5: r!.h as string };
    }
    return out;
  }

  async function columnsOf(sql: postgres.Sql): Promise<Map<string, string[]>> {
    const rows = await sql`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'schema_migrations' ORDER BY table_name, ordinal_position`;
    const out = new Map<string, string[]>();
    for (const r of rows) out.set(r.table_name as string, [...(out.get(r.table_name as string) ?? []), r.column_name as string]);
    return out;
  }

  afterAll(async () => {
    const admin = postgres(process.env.DATABASE_URL!, quiet);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.end();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("visits, their items and pages, the room's log and the import ledger hash the same before and after, as does every other row", async () => {
    // The old data room moved in, with its visits and ledger, and visits of Library's own made through its calls.
    dir = mkdtempSync(path.join(tmpdir(), "migration-0044-"));
    const file = path.join(dir, "data-room.sqlite");
    const d = new DatabaseSync(file);
    d.exec(readFileSync(path.join(FIXTURE_DIR, "data-room.sql"), "utf8"));
    d.close();
    const map = await readDataRoomMap(MAP_PATH);
    const routes = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "routes.json"), "utf8")) as { tokens: Record<string, string> };
    // The fixture's links are the same every run: an earlier run's (this file's or the import's own test) go first.
    await db().delete(invitees).where(inArray(invitees.tokenHash, ["willem", "preview", "zia", "ravi", "thandi"].map((k) => tokenHash(routes.tokens[k]!))));
    const w = await seedDataRoomWorld(map);
    const report = await importDataRoom(db(), { importer: w.owner, map, old: readOldDatabase(file), rooms: w.rooms, dryRun: false });
    expect(report.problems).toEqual([]);
    await addStep(db(), w.owner, w.rooms.apex!, "owner-approval", { approverId: "" });
    const link = await invite(db(), w.owner, w.rooms.apex!, { name: "Ana Visitor", email: "ana@apex.test", send: false });
    const token = new URL(link.link).pathname.split("/")[2]!;
    const call = (c: "open" | "beat" | "ask", body: Record<string, unknown>, now: Date) => roomCall(db(), c, { token, cookie: undefined, contentType: "application/json", body: JSON.stringify(body), userAgent: "Mozilla/5.0 Safari/605.1.15" }, now);
    const t0 = Date.now();
    const opened = await call("open", { item: w.items.apex!["for-apex"] }, new Date(t0));
    const sid = "json" in opened ? String(opened.json.sid) : "";
    await call("beat", { sid, item: w.items.apex!["for-apex"], active: 15, sections: { intro: 15 }, depth: 0.4 }, new Date(t0 + 15_000));
    await call("ask", { sid, item: w.items.apex!["for-apex"], body: "What does week one look like?" }, new Date(t0 + 20_000));
    const orgs = [w.org.id];

    // A database at 0043, holding these rows (every column 0043 has; no constraint checked while copying).
    const admin = postgres(process.env.DATABASE_URL!, quiet);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${SCRATCH}`);
    const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    const apply = async (sql: postgres.Sql, which: string[]) => {
      for (const f of which) await sql.unsafe(readFileSync(path.join(MIGRATIONS, f), "utf8"));
    };
    const scratch = postgres(scratchUrl(), quiet);
    await apply(scratch, files.filter((f) => f < "0044"));
    const columns = await columnsOf(scratch);
    expect(columns.has("room_previews")).toBe(false);
    const generated = new Set((await scratch`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND is_generated = 'ALWAYS'`).map((r) => `${r.table_name}.${r.column_name}`));
    await scratch.begin(async (tx) => {
      await tx.unsafe("SET LOCAL session_replication_role = replica");
      for (const t of columns.keys()) {
        const where = t === "organisations" ? "id" : columns.get(t)!.includes("organisation_id") ? "organisation_id" : null;
        if (!where) continue;
        const [r] = await admin.unsafe(`SELECT coalesce(json_agg(t), '[]')::text AS rows FROM "${t}" t WHERE ${where} = ANY($1::text[])`, [orgs]);
        const cols = columns.get(t)!.filter((c) => !generated.has(`${t}.${c}`)).map((c) => `"${c}"`).join(", ");
        await tx.unsafe(`INSERT INTO "${t}" (${cols}) SELECT ${cols} FROM json_populate_recordset(null::"${t}", $1::text::json)`, [r!.rows as string]);
      }
    });
    await admin.end();
    const was = await sums(scratch, columns);
    for (const t of ["visits", "visit_items", "visit_pages", "room_events", "data_room_ledger", "room_questions", "invitees", "room_items", "gate_steps"]) expect(was[t]!.rows, t).toBeGreaterThan(0);

    // Migrated on, through every migration after 0043.
    await apply(scratch, files.filter((f) => f >= "0044"));
    const after = scratch;
    expect(await sums(after, columns)).toEqual(was);
    // Everything new is empty or unset.
    const now = await columnsOf(after);
    const added = [...now].flatMap(([t, cols]) => (columns.has(t) ? cols.filter((c) => !columns.get(t)!.includes(c)).map((c) => [t, c] as const) : []));
    expect(added.length).toBeGreaterThan(0);
    for (const [t, c] of added) expect((await after.unsafe(`SELECT count(*)::int AS n FROM "${t}" WHERE "${c}" IS NOT NULL`))[0]!.n, `${t}.${c}`).toBe(0);
    for (const t of [...now.keys()].filter((t) => !columns.has(t))) expect((await after.unsafe(`SELECT count(*)::int AS n FROM "${t}"`))[0]!.n, t).toBe(0);
    await after.end();
  });
});
