/**
 * The data room moved in (docs/data-room.md, the proof's first part), against the committed fixture: the
 * old room's own database (fixtures/data-room/data-room.sql, made by running the old server) imported into
 * the rooms a person made here (lib/test/data-room.ts), with the committed import map.
 *
 * - After the import, every total equals an oracle computed straight from the old SQLite with the ported
 *   `aggregate()`: per invitee, item (an old slug counted towards the item its address leads to now) and
 *   section; per visit; downloads; questions; and each invitee's first, last, alerted and revoked times.
 *   Every old row is in the ledger under its old name, and the ledger's seconds add up to each row here.
 * - Links are stored as SHA-256 only: no token appears anywhere in the database, and each still opens.
 * - A rerun imports nothing twice; a dry run and a refused import write nothing.
 * - A Fennec stand-in (the pair set, the room on a deal, a visitor Fennec knows) receives no call, through
 *   the delivery lane, the sweeps and the retention prune, and nothing at all is queued by the import.
 */
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { dataRoomLedger, invitees, jobOutbox, roomEvents, roomItems, roomQuestions, rooms, visitItems, visitPages, visits } from "@/lib/db/schema";
import { fennecHandlers } from "@/lib/outbox/handlers/fennec";
import { roomHandlers } from "@/lib/outbox/handlers/rooms";
import { createDeliveryLane } from "@/lib/outbox/worker";
import { isOldAdminToken, tokenHash } from "@/lib/rooms/aliases";
import { updateItem } from "@/lib/rooms/items";
import { openVisit } from "@/lib/rooms/visitor";
import { rawRows } from "@/lib/rooms/visits/activity";
import { aggregate, type Totals } from "@/lib/rooms/visits/aggregate";
import { endVisits, pruneVisits } from "@/lib/rooms/visits/sweep";
import { proxy } from "@/proxy";
import { FIXTURE_DIR, MAP_PATH, seedDataRoomWorld, type DataRoomWorld } from "@/lib/test/data-room";
import { post } from "@/lib/test/visits";
import { IMPORTED_QUIET, importDataRoom, NOT_SENT, readDataRoomMap, readOldDatabase, type DataRoomMap, type DataRoomReport, type OldDatabase } from "./data-room";

vi.hoisted(() => {
  process.env.LIBRARY_FENNEC_SECRET = "library-fennec-pair-secret-for-the-data-room-import-0123";
  process.env.FENNEC_ORIGIN = "https://crm.data-room.test";
});

const db = () => getDb();
const ADMIN = "fixture-admin-token-0123456789abcdef";
const routes = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "routes.json"), "utf8")) as { tokens: Record<string, string> };
const MINTED = ["willem", "preview", "zia", "ravi", "thandi"].map((k) => routes.tokens[k]!);

let dir: string;
let sqlitePath: string;
let map: DataRoomMap;
let old: OldDatabase;
let w: DataRoomWorld;
let report: DataRoomReport;
const outward: string[] = [];

/** The fixture's SQL as a database file, as a backup of the old room's would be. */
function fixtureDatabase(): string {
  const file = path.join(dir, "data-room.sqlite");
  const d = new DatabaseSync(file);
  d.exec(readFileSync(path.join(FIXTURE_DIR, "data-room.sql"), "utf8"));
  d.close();
  return file;
}

async function drain(): Promise<void> {
  const lane = createDeliveryLane(db(), { handlers: [fennecHandlers(), roomHandlers({ apiUrl: "https://mail.data-room.test", slackUrl: "https://slack.data-room.test" })] });
  for (let i = 0; i < 20 && (await lane.tick("data-room-test")) > 0; i++);
}

const jobsOfOrg = async () => (await db().select({ payload: jobOutbox.payload }).from(jobOutbox)).filter((j) => j.payload.organisationId === w.org.id).length;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "data-room-import-"));
  sqlitePath = fixtureDatabase();
  old = readOldDatabase(sqlitePath);
  map = await readDataRoomMap(MAP_PATH);
  // The fixture's links are the same every run: an earlier run's are removed with their rooms' records.
  await db().delete(invitees).where(inArray(invitees.tokenHash, MINTED.map(tokenHash)));
  // Every call out is answered; one that names this world (its organisation, rooms or owner) is recorded.
  // The lane and the sweeps run over the whole database, so other tests' leftovers go out through here too.
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const said = `${url} ${String(init?.body ?? "")}`;
    if (w && [w.org.id, w.owner.email, ...Object.values(w.rooms)].some((x) => said.includes(x))) outward.push(new URL(url).origin);
    return Response.json({ accepted: true, ok: true, id: "stand-in" }, { status: 202 });
  });
  w = await seedDataRoomWorld(map);
  // Apex's room is a deal room and Willem a contact Fennec knows: everything that would tell Fennec is in place.
  await db().update(rooms).set({ fennecDealId: "dl_apex" }).where(eq(rooms.id, w.rooms.apex!));
  await drain();
  outward.length = 0;
});
afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

/** Old room id, then old slug, to the address the oracle counts it under: the item's own, `home` or `deck`. */
function oracleKey(doc: string): string {
  if (doc === "_home") return "home";
  if (doc === "_deck") return "deck";
  const to = map.moved[doc];
  return to === undefined ? doc : to === "" ? "home" : to;
}

/** A Library item key back to the address it answers at (`home`, `deck`, or an old name kept). */
function addressOf(oldRoom: string, key: string): string {
  const entry = Object.entries(w.items[oldRoom]!).find(([, id]) => id === key);
  if (!entry) return key;
  return entry[0] === "_home" ? "home" : entry[0] === "_deck" ? "deck" : entry[0];
}

const emailOfOld = (id: number) => old.invitees.find((i) => i.id === id)!.email.toLowerCase();
const plain = (m: Map<string, Map<string, Totals>>) => Object.fromEntries([...m].map(([who, items]) => [who, Object.fromEntries([...items].sort(([a], [b]) => a.localeCompare(b)))]));

describe("the data room moved in", () => {
  it("refuses a room that does not keep the old room's addresses, and writes nothing", async () => {
    const broken = await seedDataRoomWorld(map);
    const [item] = await db().select().from(roomItems).where(eq(roomItems.id, broken.items.apex!["working-with-us"]!));
    await updateItem(db(), broken.owner, item!.id, { title: item!.title, summary: item!.summary ?? "", slug: item!.slug, aliases: "how-we-work", downloadAlias: "", downloadName: "", downloads: true, watermark: false, print: true, gated: false, isHome: false });
    const r = await importDataRoom(db(), { importer: broken.owner, map, old, rooms: broken.rooms, dryRun: false });
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([expect.stringMatching(/the item at working-with-us should keep the old address paper/)]);
    expect(await db().select({ n: count() }).from(invitees).where(inArray(invitees.roomId, Object.values(broken.rooms)))).toEqual([{ n: 0 }]);
    // Without saying where an old room with links goes, nothing is imported either.
    const unnamed = await importDataRoom(db(), { importer: broken.owner, map, old, rooms: { bramble: broken.rooms.bramble! }, dryRun: false });
    expect(unnamed.problems).toEqual([expect.stringMatching(/The old room "apex" has 4 link\(s\): say which room here it becomes, --room apex=<room id>/)]);
  });

  it("reads a copy from a read-only folder, and refuses a live database", async () => {
    const ro = path.join(dir, "read-only");
    mkdirSync(ro);
    copyFileSync(sqlitePath, path.join(ro, "data-room.sqlite"));
    chmodSync(ro, 0o555);
    try {
      expect(readOldDatabase(path.join(ro, "data-room.sqlite")).sessions).toHaveLength(old.sessions.length);
      expect(readdirSync(ro)).toEqual(["data-room.sqlite"]);
    } finally {
      chmodSync(ro, 0o755);
    }
    writeFileSync(`${sqlitePath}-wal`, "unmerged frames");
    expect(() => readOldDatabase(sqlitePath)).toThrow(/a live database, not a copy/);
    rmSync(`${sqlitePath}-wal`);
  });

  it("refuses a room that is not published, a draft or one an agent holds, saying to publish it first, and writes nothing", async () => {
    const draft = await seedDataRoomWorld(map);
    const before = await db().select({ n: count() }).from(invitees).where(inArray(invitees.roomId, Object.values(draft.rooms)));
    // As a room made today is until a person publishes it.
    await db().update(rooms).set({ opensOnPublish: true }).where(eq(rooms.id, draft.rooms.apex!));
    for (const dryRun of [true, false]) {
      const r = await importDataRoom(db(), { importer: draft.owner, map, old, rooms: draft.rooms, dryRun });
      expect(r.ok).toBe(false);
      expect(r.problems).toEqual([expect.stringMatching(/this room is a draft, so no link to it would answer\. Publish it first/)]);
    }
    await db().update(rooms).set({ opensOnPublish: null, held: true, preparedBy: draft.owner.id, preparedAs: "draft" }).where(eq(rooms.id, draft.rooms.apex!));
    const held = await importDataRoom(db(), { importer: draft.owner, map, old, rooms: draft.rooms, dryRun: false });
    expect(held.problems).toEqual([expect.stringMatching(/an agent prepared this room and it is not published yet/)]);
    expect(await db().select({ n: count() }).from(invitees).where(inArray(invitees.roomId, Object.values(draft.rooms)))).toEqual(before);
    expect(await db().select({ n: count() }).from(dataRoomLedger).where(eq(dataRoomLedger.organisationId, draft.org.id))).toEqual([{ n: 0 }]);
    // Published by a person, the same room takes the import's checks as any other.
    await db().update(rooms).set({ held: null, preparedBy: null, preparedAs: null, opensOnPublish: true, publishedAt: new Date(), publishedBy: draft.owner.id }).where(eq(rooms.id, draft.rooms.apex!));
    expect((await importDataRoom(db(), { importer: draft.owner, map, old, rooms: draft.rooms, dryRun: true })).problems).toEqual([]);
  });

  it("checks and counts everything in a dry run, and writes nothing", async () => {
    const jobs = await jobsOfOrg();
    const dry = await importDataRoom(db(), { importer: w.owner, map, old, rooms: w.rooms, adminToken: ADMIN, dryRun: true });
    expect(dry).toMatchObject({ ok: true, dryRun: true, problems: [] });
    expect(dry.imported).toEqual({ invitees: 5, visits: 6, visitItems: expect.any(Number), visitPages: expect.any(Number), events: 40, questions: 2, outbox: 7 });
    expect(await db().select({ n: count() }).from(invitees).where(inArray(invitees.roomId, Object.values(w.rooms)))).toEqual([{ n: 0 }]);
    expect(await db().select({ n: count() }).from(dataRoomLedger).where(eq(dataRoomLedger.organisationId, w.org.id))).toEqual([{ n: 0 }]);
    expect(await jobsOfOrg()).toBe(jobs);
  });

  it("imports every link, visit, read, download, question and message, and queues nothing", async () => {
    const jobs = await jobsOfOrg();
    report = await importDataRoom(db(), { importer: w.owner, map, old, rooms: w.rooms, adminToken: ADMIN, dryRun: false });
    expect(report).toMatchObject({ ok: true, problems: [], skipped: {}, updated: 0, adminLink: true, outbox: { sent: 2, notSent: 5 }, kept: { _privacy: 2 } });
    // 21 old reads are 15 items' rows: in the founder's visit the home and three cut pages (who-we-are, what-we-do,
    // products) are one, and paper and how-we-work one; in Willem's, work-acme and our-work, and paper and
    // working-with-us. Their sections fold the same way: 40 old rows, 34 here.
    expect(report.imported).toEqual({ invitees: 5, visits: 6, visitItems: 15, visitPages: 34, events: 40, questions: 2, outbox: 7 });
    expect(await jobsOfOrg()).toBe(jobs);
  });

  it("holds every total to the old room's, by the ported aggregate()", async () => {
    for (const [oldRoom, roomId] of Object.entries(w.rooms)) {
      const ids = new Set(old.invitees.filter((i) => i.room === oldRoom).map((i) => i.id));
      const sessions = new Map(old.sessions.filter((s) => ids.has(s.invitee_id)).map((s) => [s.id, s]));
      const oracle = aggregate(
        old.docReads.filter((r) => sessions.has(r.session_id)).map((r) => ({ invitee_id: emailOfOld(sessions.get(r.session_id)!.invitee_id), item: oracleKey(r.doc), seconds: r.seconds, max_depth: r.max_depth, last_at: r.last_at })),
        old.sectionReads.filter((r) => sessions.has(r.session_id)).map((r) => ({ invitee_id: emailOfOld(sessions.get(r.session_id)!.invitee_id), item: oracleKey(r.doc), part: r.section, seconds: r.seconds })),
      );
      const people = new Map((await db().select().from(invitees).where(eq(invitees.roomId, roomId))).map((i) => [i.id, i]));
      const raw = await rawRows(db(), roomId);
      const here = aggregate(
        raw.items.map((r) => ({ ...r, invitee_id: people.get(r.invitee_id)!.email, item: addressOf(oldRoom, r.item) })),
        raw.parts.map((r) => ({ ...r, invitee_id: people.get(r.invitee_id)!.email, item: addressOf(oldRoom, r.item) })),
      );
      expect(oracle.size, oldRoom).toBeGreaterThan(0);
      expect(plain(here), oldRoom).toEqual(plain(oracle));

      // Each visit, as the old room recorded it.
      for (const s of sessions.values()) {
        const [v] = await db().select().from(visits).where(eq(visits.id, s.id));
        expect(v, s.id).toMatchObject({
          roomId,
          inviteeId: [...people.values()].find((p) => p.email === emailOfOld(s.invitee_id))!.id,
          startedAt: new Date(s.started_at),
          lastBeatAt: new Date(s.last_beat_at),
          lastCountedAt: new Date(s.last_counted_at!),
          leavingAt: s.final_at ? new Date(s.final_at) : null,
          endedAt: new Date(s.finalised_at!),
          browser: s.ua_family,
          lastPart: s.last_section,
          seconds: old.docReads.filter((r) => r.session_id === s.id).reduce((n, r) => n + r.seconds, 0),
          openedAt: null,
          quiet: IMPORTED_QUIET,
        });
        expect(addressOf(oldRoom, v!.firstItem!)).toBe(oracleKey(s.first_doc!));
        expect(addressOf(oldRoom, v!.lastItem!)).toBe(oracleKey(s.last_doc!));
      }

      // Each invitee's times.
      for (const inv of old.invitees.filter((i) => i.room === oldRoom)) {
        const p = [...people.values()].find((x) => x.email === inv.email.toLowerCase())!;
        const t = (ms: number | null) => (ms === null ? null : new Date(ms));
        expect({ first: p.firstSeenAt, last: p.lastSeenAt, alerted: p.alertedAt, revoked: p.revokedAt, created: p.createdAt, role: p.role, contact: p.fennecContactId, legacy: p.legacyToken }).toEqual({
          first: t(inv.first_seen_at), last: t(inv.last_seen_at), alerted: t(inv.alerted_at), revoked: t(inv.revoked_at), created: t(inv.created_at), role: inv.role, contact: inv.fennec_contact_id, legacy: true,
        });
      }

      // Downloads and the log's kinds.
      const oldEvents = old.events.filter((e) => ids.has(e.invitee_id));
      const events = await db().select().from(roomEvents).where(eq(roomEvents.roomId, roomId));
      const tally = (xs: string[]) => Object.fromEntries([...Map.groupBy(xs, (x) => x)].map(([k, v]) => [k, v.length]).sort());
      const KIND: Record<string, string> = { session: "visit", view: "view", pdf: "download", end: "end", question: "question" };
      expect(tally(events.map((e) => e.kind))).toEqual(tally(oldEvents.map((e) => KIND[e.kind]!)));
      expect(tally(events.filter((e) => e.kind === "download").map((e) => `${people.get(e.inviteeId!)!.email} ${addressOf(oldRoom, e.itemId!)} ${e.visitId ?? "-"}`))).toEqual(
        tally(oldEvents.filter((e) => e.kind === "pdf").map((e) => `${emailOfOld(e.invitee_id)} ${oracleKey(e.doc!)} ${e.session_id ?? "-"}`)),
      );

      // Questions: who, where, what.
      const asked = await db().select().from(roomQuestions).where(eq(roomQuestions.roomId, roomId));
      expect(asked.map((q) => [people.get(q.inviteeId)!.email, addressOf(oldRoom, q.itemKey), q.part, q.body, q.visitId, q.createdAt.getTime()]).sort()).toEqual(
        old.questions.filter((q) => ids.has(q.invitee_id)).map((q) => [emailOfOld(q.invitee_id), oracleKey(q.doc ?? "_home"), q.section, q.body, q.session_id, q.created_at]).sort(),
      );
    }
  });

  it("keeps every old row in the ledger under its old name, adding up to the rows here", async () => {
    const ledger = await db().select().from(dataRoomLedger).where(eq(dataRoomLedger.organisationId, w.org.id));
    const of = (t: string) => ledger.filter((l) => l.oldTable === t);
    expect({ invitee: of("invitee").length, session: of("session").length, doc_read: of("doc_read").length, section_read: of("section_read").length, event: of("event").length, question: of("question").length, outbox: of("outbox").length, room: of("room").length }).toEqual({
      invitee: old.invitees.length, session: old.sessions.length, doc_read: old.docReads.length, section_read: old.sectionReads.length, event: old.events.length, question: old.questions.length, outbox: old.outbox.length, room: 2,
    });
    for (const r of await db().select().from(visitItems).where(inArray(visitItems.visitId, old.sessions.map((s) => s.id)))) {
      const from = of("doc_read").filter((l) => l.newKey === `${r.visitId}/${r.itemKey}`);
      expect(from.reduce((n, l) => n + Number(l.detail!.seconds), 0), `${r.visitId}/${r.itemKey}`).toBe(r.seconds);
    }
    for (const r of await db().select().from(visitPages).where(inArray(visitPages.visitId, old.sessions.map((s) => s.id)))) {
      const from = of("section_read").filter((l) => l.newKey === `${r.visitId}/${r.itemKey}/${r.part}`);
      expect(from.reduce((n, l) => n + Number(l.detail!.seconds), 0)).toBe(r.seconds);
    }
    // Two old slugs read in one visit are one item's row here, and both old names are kept.
    const merged = of("doc_read").filter((l) => ["work-acme", "our-work"].includes(String(l.detail!.doc)) && l.newKey!.startsWith(old.sessions.find((s) => old.docReads.some((r) => r.session_id === s.id && r.doc === "work-acme"))!.id));
    expect(new Set(merged.map((l) => l.newKey)).size).toBe(1);
    expect(merged.map((l) => l.detail!.doc).sort()).toEqual(["our-work", "work-acme"]);
    // The old room's Fennec state, and the ids of the notes it wrote.
    expect(of("session").map((l) => l.detail!.fennecState).sort()).toEqual(old.sessions.map((s) => s.fennec_state).sort());
    expect(of("session").filter((l) => l.detail!.fennecActivityId).length).toBe(old.sessions.filter((s) => s.fennec_activity_id).length);
    // Every message the old room never sent is marked as such.
    expect(of("outbox").filter((l) => l.detail!.status === NOT_SENT).map((l) => l.detail!.kind)).toEqual(old.outbox.filter((m) => !m.done_at).map((m) => m.kind));
  });

  it("stores each link as its SHA-256 only, and each still opens its room", async () => {
    const tables = (await db().execute(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)) as unknown as Array<{ tablename: string }>;
    for (const { tablename } of tables) {
      const [hit] = (await db().execute(sql.raw(`SELECT count(*)::int AS n FROM "${tablename}" t WHERE t::text LIKE ANY (ARRAY[${[...MINTED, ADMIN].map((x) => `'%${x}%'`).join(",")}])`))) as unknown as Array<{ n: number }>;
      expect(hit!.n, tablename).toBe(0);
    }
    for (const [who, token] of Object.entries(routes.tokens).filter(([k]) => ["willem", "preview", "ravi", "thandi"].includes(k))) {
      const v = await openVisit(db(), token, undefined);
      expect(v?.room.id, who).toBe(who === "thandi" ? w.rooms.bramble : w.rooms.apex);
    }
    expect(await openVisit(db(), routes.tokens.zia!, undefined)).toBeNull();
    expect(await isOldAdminToken(db(), ADMIN)).toBe(true);
    expect(await isOldAdminToken(db(), "not-the-admin-token-0123456789")).toBe(false);
  });

  it("leads the old admin page to the rooms list behind sign-in, and nothing else", async () => {
    const at = (p: string, method = "GET") => proxy(new NextRequest(`http://127.0.0.1:3480${p}`, { method, headers: { host: "127.0.0.1:3480" } }));
    for (const p of [`/r/_admin/${ADMIN}`, `/r/_admin/${ADMIN}/`, `/r/_admin/${ADMIN}/api/state`, `/r/_admin/${ADMIN}/references?room=apex`]) {
      const res = await at(p);
      expect(res.status, p).toBe(302);
      expect(res.headers.get("location")).toBe(`${env().BASE_URL.replace(/\/+$/, "")}/rooms`);
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    }
    expect((await at(`/r/_admin/${ADMIN}`, "HEAD")).status).toBe(302);
    // Another token, or none, routes on to the room's 404 like any unknown link.
    for (const p of ["/r/_admin/not-the-admin-token-0123456789", "/r/_admin/", "/r/_admin"]) expect((await at(p)).status, p).not.toBe(302);
  });

  it("imports nothing twice", async () => {
    const before = await Promise.all([visits, visitItems, visitPages].map(async (t) => (await db().select({ n: count() }).from(t).where(inArray(t === visits ? visits.id : (t as typeof visitItems).visitId, old.sessions.map((s) => s.id))))[0]!.n));
    const events = (await db().select({ n: count() }).from(roomEvents).where(inArray(roomEvents.roomId, Object.values(w.rooms))))[0]!.n;
    const again = await importDataRoom(db(), { importer: w.owner, map, old, rooms: w.rooms, dryRun: false });
    expect(again).toMatchObject({ ok: true, updated: 0, skipped: {}, imported: { invitees: 0, visits: 0, visitItems: 0, visitPages: 0, events: 0, questions: 0, outbox: 0 } });
    expect(again.already).toEqual({ invitees: 5, visits: 6, visitItems: 0, visitPages: 0, events: 40, questions: 2, outbox: 7 });
    const after = await Promise.all([visits, visitItems, visitPages].map(async (t) => (await db().select({ n: count() }).from(t).where(inArray(t === visits ? visits.id : (t as typeof visitItems).visitId, old.sessions.map((s) => s.id))))[0]!.n));
    expect(after).toEqual(before);
    expect((await db().select({ n: count() }).from(roomEvents).where(inArray(roomEvents.roomId, Object.values(w.rooms))))[0]!.n).toBe(events);
    // Imported into one room, an old room is not imported into another.
    const elsewhere = await importDataRoom(db(), { importer: w.owner, map, old, rooms: { ...w.rooms, apex: w.rooms.bramble! }, dryRun: true });
    expect(elsewhere.problems.join("\n")).toMatch(/The old room "apex" was imported into rom_/);
  });

  it("tells Fennec nothing: the lane, the sweeps and the prune send no call", async () => {
    const jobs = await jobsOfOrg();
    await drain();
    await endVisits(db(), new Date(Date.now() + 3_600_000));
    await db().update(rooms).set({ retentionDays: 3650 }).where(eq(rooms.id, w.rooms.apex!));
    await pruneVisits(db());
    await drain();
    expect(outward).toEqual([]);
    expect(await jobsOfOrg()).toBe(jobs);
    // Every imported visit is as the old room ended it.
    const here = await db().select({ id: visits.id, endedAt: visits.endedAt }).from(visits).where(and(inArray(visits.id, old.sessions.map((s) => s.id))));
    expect(Object.fromEntries(here.map((v) => [v.id, v.endedAt?.getTime()]))).toEqual(Object.fromEntries(old.sessions.map((s) => [s.id, s.finalised_at])));

    // The stand-in does hear this world: Willem's first visit after the move is told to Fennec, as any is.
    const clock = { t: Date.now() };
    const opened = await post(clock, routes.tokens.willem!, "open", { item: w.items.apex!._home });
    clock.t += 15_000;
    expect(await post(clock, routes.tokens.willem!, "beat", { sid: opened.sid, item: w.items.apex!._home, active: 15, sections: { hero: 15 }, depth: 1 })).toMatchObject({ status: 200, counted: 15 });
    expect(String(opened.sid)).toMatch(/^vis_/);
    await drain();
    expect(outward).toContain("https://crm.data-room.test");
  });
});
