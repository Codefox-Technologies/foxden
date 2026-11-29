/**
 * The old data room moved in (WS13): its links, visits, reads, downloads, questions
 * and outbox, read from a copy of its SQLite (tools/data-room/lib/db.mjs's schema) into the rooms a person
 * has already made and published here, so every link it ever sent still opens and every number it
 * counted is still counted.
 *
 * - **Into rooms that are published.** A room that is a draft, or one an agent holds, is refused with "publish it
 *   first": its links would answer nowhere (0096), and an import whose report says five links are in while none of
 *   them opens is worse than one that refuses.
 * - **Into rooms that exist.** The importer makes no room and publishes nothing (publishing is a person's
 *   deliberate act). Each old room with links is named a room here when it is run
 *   (`--room apex=<room id>`), and that room is checked against the import map first: an item at each of
 *   the old room's addresses, its home, the old addresses (`moved`) on the items they now lead to, the
 *   NDA's items gated, the download at its address with its file name. Anything missing refuses the whole
 *   import, saying what to set; nothing is written.
 * - **Links stay links.** Each invitee keeps their 22-character token, stored as its SHA-256 only
 *   (`legacy_token`), with their name, address, role, Fennec contact, when invited, first and last seen,
 *   alerted and revoked. The token is never kept, logged or reported.
 * - **Numbers stay numbers.** A visit keeps its id (`s_...`), its times, where it began and ended, its
 *   browser family and its seconds; its reads and sections become `visit_items` and `visit_pages`. An old
 *   slug counts towards the item its address now leads to (the alias table: `moved`, or the item's own
 *   slug), so two old slugs read in one visit are one item's row, summed; the old name is kept in the
 *   ledger beside each row it came from, so nothing is dropped. A key with no item (the privacy page's
 *   `_privacy`) keeps its old name. The log's rows keep their kinds (a visit, a view, a download, an end,
 *   a question) and times.
 * - **Already handled.** Everything the old room did outward stays done: nothing here is sent to Fennec,
 *   Slack, mail or an inbox, and an imported visit carries `quiet` saying so, so a sweep never treats it
 *   as news. Its Fennec state, and the id of the note the old room wrote, go in the ledger. A message still
 *   waiting in the old outbox is recorded as "not sent, room moved".
 * - **Once.** Every old row read is in the ledger (0028), and a rerun skips what it finds there, so it
 *   imports nothing twice (a visit past a room's retention is not brought back). A rerun does carry what
 *   only moves one way: an invitee's last seen later, first seen earlier, alerted or revoked since. A visit
 *   still open in the old room is left for a later run, and one changed since it was imported is counted
 *   and left as it was.
 * - **A dry run** reads and checks everything and writes nothing. Only an admin imports, into rooms they
 *   manage.
 */
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod/v3";
import type { Db } from "@/lib/db/client";
import { audit, dataRoomImports, dataRoomLedger, invitees, roomEvents, roomItems, roomQuestions, visitItems, visitPages, visits, type OldTable } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tokenHash } from "@/lib/rooms/aliases";
import { requireRoomManager, roomIsOut, type RoomRow } from "@/lib/rooms/rooms";
import { HOME_KEY } from "@/lib/rooms/visits/track";
import type { Viewer } from "@/lib/spaces/access";
import { adminImporter } from "./operator";

// ---------------------------------------------------------------------- the map

const Slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);

export const DataRoomMap = z.object({
  format: z.literal("library-data-room-map"),
  version: z.literal(1),
  /** The old service's name here (`data_room_imports.source`). */
  source: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
  about: z.string().optional(),
  /** The old room's MOVED: an old address and the address it leads to now ("" is the room's home). */
  moved: z.record(Slug, z.union([Slug, z.literal("")])),
  rooms: z.record(
    z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
    z.object({
      /** The old room's live addresses, each an item here at the same address. */
      items: z.array(Slug),
      /** The addresses behind the old room's NDA: gated items here. */
      gated: z.array(Slug).default([]),
      /** A download the old room counted under a key of its own (`_deck`): where it is and what it is saved as. */
      downloads: z.record(z.string().regex(/^_[a-z]+$/), z.object({ address: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/), fileName: z.string().min(1).max(120), gated: z.boolean().default(false) })).default({}),
    }),
  ),
});
export type DataRoomMap = z.infer<typeof DataRoomMap>;

export async function readDataRoomMap(path: string): Promise<DataRoomMap> {
  return DataRoomMap.parse(JSON.parse(await readFile(path, "utf8")));
}

// ------------------------------------------------------------ the old database

export interface OldInvitee {
  id: number;
  token: string;
  room: string;
  name: string;
  email: string;
  role: string | null;
  fennec_contact_id: string | null;
  fennec_deal_id: string | null;
  created_at: number;
  revoked_at: number | null;
  first_seen_at: number | null;
  last_seen_at: number | null;
  alerted_at: number | null;
}
export interface OldSession {
  id: string;
  invitee_id: number;
  started_at: number;
  last_beat_at: number;
  last_counted_at: number | null;
  final_at: number | null;
  finalised_at: number | null;
  first_doc: string | null;
  last_doc: string | null;
  last_section: string | null;
  ua_family: string | null;
  fennec_state: string;
  fennec_activity_id: string | null;
  fennec_error: string | null;
  fennec_attempts: number;
}
export interface OldDocRead {
  session_id: string;
  doc: string;
  seconds: number;
  max_depth: number;
  first_at: number;
  last_at: number;
}
export interface OldSectionRead {
  session_id: string;
  doc: string;
  section: string;
  seconds: number;
}
export interface OldEvent {
  id: number;
  invitee_id: number;
  session_id: string | null;
  kind: string;
  doc: string | null;
  at: number;
  data: string | null;
}
export interface OldQuestion {
  id: number;
  invitee_id: number;
  session_id: string | null;
  doc: string | null;
  section: string | null;
  body: string;
  created_at: number;
}
export interface OldOutbox {
  id: number;
  kind: string;
  payload: string;
  attempts: number;
  last_error: string | null;
  created_at: number;
  done_at: number | null;
}
export interface OldRoomState {
  room: string;
  nda_unlocked: number;
  nda_signed_on: string | null;
  updated_at: number;
}

export interface OldDatabase {
  roomState: OldRoomState[];
  invitees: OldInvitee[];
  sessions: OldSession[];
  docReads: OldDocRead[];
  sectionReads: OldSectionRead[];
  events: OldEvent[];
  questions: OldQuestion[];
  outbox: OldOutbox[];
}

/** The columns this reads, per table: an old database missing one is not the old room's. */
const COLUMNS: Record<string, string[]> = {
  room_state: ["room", "nda_unlocked", "nda_signed_on", "updated_at"],
  invitees: ["id", "token", "room", "name", "email", "role", "fennec_contact_id", "fennec_deal_id", "created_at", "revoked_at", "first_seen_at", "last_seen_at", "alerted_at"],
  sessions: ["id", "invitee_id", "started_at", "last_beat_at", "last_counted_at", "final_at", "finalised_at", "first_doc", "last_doc", "last_section", "ua_family", "fennec_state", "fennec_activity_id", "fennec_error", "fennec_attempts"],
  doc_reads: ["session_id", "doc", "seconds", "max_depth", "first_at", "last_at"],
  section_reads: ["session_id", "doc", "section", "seconds"],
  events: ["id", "invitee_id", "session_id", "kind", "doc", "at", "data"],
  questions: ["id", "invitee_id", "session_id", "doc", "section", "body", "created_at"],
  outbox: ["id", "kind", "payload", "attempts", "last_error", "created_at", "done_at"],
};

/**
 * The old room's rows, read from a copy of its database (taken with SQLite's backup),
 * with node:sqlite, as the old room reads it. The copy is opened read-only and immutable, so it can sit in
 * a read-only mount and nothing is made beside it. A file with a non-empty `-wal` beside it is a live
 * database, whose latest rows an immutable read would miss: it is refused.
 */
export function readOldDatabase(path: string): OldDatabase {
  if (existsSync(`${path}-wal`) && statSync(`${path}-wal`).size > 0) throw new Error(`${path} has a write-ahead log beside it: it is a live database, not a copy. Take a copy with SQLite's backup and import that.`);
  const db = new DatabaseSync(new URL(`${pathToFileURL(path).href}?immutable=1`), { readOnly: true });
  try {
    for (const [table, want] of Object.entries(COLUMNS)) {
      const have = new Set((db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{ name: string }>).map((c) => c.name));
      const missing = want.filter((c) => !have.has(c));
      if (missing.length) throw new Error(`${path} is not the old data room's database: its ${table} table has no ${missing.join(", ")}.`);
    }
    const all = <T>(table: string, order: string) => db.prepare(`SELECT ${COLUMNS[table]!.join(", ")} FROM ${table} ORDER BY ${order}`).all() as T[];
    return {
      roomState: all("room_state", "room"),
      invitees: all("invitees", "id"),
      sessions: all("sessions", "started_at, id"),
      docReads: all("doc_reads", "session_id, first_at, doc"),
      sectionReads: all("section_reads", "session_id, doc, section"),
      events: all("events", "id"),
      questions: all("questions", "id"),
      outbox: all("outbox", "id"),
    };
  } finally {
    db.close();
  }
}

// ------------------------------------------------------------------ the report

const COUNTED = ["invitees", "visits", "visitItems", "visitPages", "events", "questions", "outbox"] as const;
type Counted = (typeof COUNTED)[number];

export interface DataRoomReport {
  ok: boolean;
  dryRun: boolean;
  source: string;
  /** What stops the import, each saying what to set. Nothing is written while there are any. */
  problems: string[];
  rooms: Array<{ old: string; roomId: string; name: string; links: number }>;
  /** Rows written by this run. */
  imported: Record<Counted, number>;
  /** Rows a run before this one imported (the ledger's), left as they are. */
  already: Record<Counted, number>;
  /** Invitees imported before whose one-way facts (seen, alerted, revoked) moved since. */
  updated: number;
  /** Old rows not imported, by why. */
  skipped: Record<string, number>;
  /** Old keys with no item here, counted under their old name, with the seconds read on each. */
  kept: Record<string, number>;
  /** The old outbox: messages it sent, and those it never did ("not sent, room moved"). */
  outbox: { sent: number; notSent: number };
  /** Whether the old admin page now leads to the rooms list. */
  adminLink: boolean;
}

const zero = (): Record<Counted, number> => Object.fromEntries(COUNTED.map((k) => [k, 0])) as Record<Counted, number>;

/** What an imported visit says about why nothing about it goes outward. */
export const IMPORTED_QUIET = "imported from the old data room, which handled it";
/** What becomes of a message the old room never sent. */
export const NOT_SENT = "not sent, room moved";

const TOKEN22 = /^[A-Za-z0-9_-]{22}$/;
const KINDS: Record<string, string> = { session: "visit", view: "view", pdf: "download", end: "end", question: "question" };

class DryRun extends Error {}

interface Target {
  old: string;
  room: RoomRow;
  /** An old document key, the key Library counts it under: an item's id, `_home`, or its old name. */
  keyOf: (doc: string) => string;
  /** The item a key names in this room, or null. */
  itemOf: (key: string) => string | null;
  downloadAddress: (doc: string) => string;
}

/** Checks one room against the map; answers what to set, or how its old keys map. */
async function checkRoom(db: Db, viewer: Viewer, old: string, roomId: string, map: DataRoomMap, problems: string[]): Promise<Target | null> {
  const want = map.rooms[old];
  if (!want) {
    problems.push(`The map has no room "${old}": its rooms are ${Object.keys(map.rooms).join(", ")}.`);
    return null;
  }
  let room: RoomRow;
  try {
    room = (await requireRoomManager(db, viewer, roomId)).room;
  } catch {
    problems.push(`${roomId} (for "${old}") is not a room you manage here. Its id is in its address, /rooms/<id>.`);
    return null;
  }
  const live = await db.select().from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt)));
  const bySlug = new Map(live.map((i) => [i.slug, i]));
  const home = live.find((i) => i.isHome) ?? null;
  const say = (s: string) => problems.push(`${room.name}: ${s}`);
  // A room that is not out answers at no link (lib/rooms/rooms.ts `roomIsOut`), so the links this brings in would be
  // dead ones while its report said they were in. It is refused, with what to do: the room is complete by now (the
  // checks below ask for every item), so publishing it for the people you name lets nobody in before their links arrive.
  if (room.held) say("an agent prepared this room and it is not published yet, so no link to it would answer. Publish it on its page first, then import.");
  else if (!roomIsOut(room)) say("this room is a draft, so no link to it would answer. Publish it first (choose \"Only people I name\": nobody can open it until their links are imported), then import.");
  if (!home && Object.values(map.moved).includes("")) say(`no item is the room's home. Old addresses (${Object.entries(map.moved).filter(([, t]) => t === "").map(([k]) => k).join(", ")}) lead to it.`);
  for (const slug of want.items) if (!bySlug.has(slug)) say(`no item answers at ${slug}. Give the item that shows it the address ${slug} (its settings, Address).`);
  for (const [from, to] of Object.entries(map.moved)) {
    if (to !== "" && !want.items.includes(to)) continue;
    const target = to === "" ? home : bySlug.get(to);
    if (target && !target.aliases.includes(from)) say(`the item at ${to === "" ? "the home" : to} should keep the old address ${from} (its settings, Old addresses).`);
  }
  for (const slug of want.gated) {
    const item = bySlug.get(slug);
    if (item && !item.gated) say(`${slug} was behind the NDA in the old room: mark its item gated.`);
  }
  const downloads = new Map<string, (typeof live)[number]>();
  for (const [key, d] of Object.entries(want.downloads)) {
    const item = live.find((i) => i.downloadAlias?.toLowerCase() === d.address.toLowerCase());
    if (!item) {
      say(`no item downloads as ${d.address}. Give the file it sends that download address.`);
      continue;
    }
    if (item.downloadName !== d.fileName) say(`${d.address} should be saved as "${d.fileName}" (its settings, Saved as).`);
    if (!item.downloads) say(`${d.address}'s item has downloads off.`);
    if (d.gated && (!item.gated || !item.lockedPageId)) say(`${d.address} sent a shorter version until the NDA was signed: gate its item, and choose what it shows while locked.`);
    downloads.set(key, item);
  }
  const homeKey = home?.id ?? HOME_KEY;
  const ids = new Set(live.map((i) => i.id));
  return {
    old,
    room,
    keyOf: (doc) => {
      if (doc === HOME_KEY) return homeKey;
      const download = downloads.get(doc);
      if (download) return download.id;
      const own = bySlug.get(doc);
      if (own) return own.id;
      const to = map.moved[doc];
      if (to === "") return homeKey;
      if (to !== undefined && bySlug.has(to)) return bySlug.get(to)!.id;
      return doc;
    },
    itemOf: (key) => (ids.has(key) ? key : null),
    downloadAddress: (doc) => (want.downloads[doc] ? want.downloads[doc]!.address : `doc/${doc}.pdf`),
  };
}

export interface DataRoomImport {
  importer: Viewer & { email: string };
  map: DataRoomMap;
  old: OldDatabase;
  /** Each old room with links, and the room here it becomes. */
  rooms: Record<string, string>;
  /** The old service's ADMIN_TOKEN, when its admin page should lead to the rooms list; only its SHA-256 is kept. */
  adminToken?: string | null;
  dryRun: boolean;
}

const at = (ms: number | null) => (ms === null || ms === undefined ? null : new Date(Number(ms)));
const clip = (s: string | null, max: number) => {
  const v = (s ?? "").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, max) : null;
};

/** Imports the old room's rows into the named rooms; answers the report (`ok` false: nothing was written). */
export async function importDataRoom(db: Db, input: DataRoomImport): Promise<DataRoomReport> {
  const { map, old } = input;
  const report: DataRoomReport = { ok: false, dryRun: input.dryRun, source: map.source, problems: [], rooms: [], imported: zero(), already: zero(), updated: 0, skipped: {}, kept: {}, outbox: { sent: 0, notSent: 0 }, adminLink: false };
  const skip = (why: string, n = 1) => (report.skipped[why] = (report.skipped[why] ?? 0) + n);
  const importer = await adminImporter(db, input.importer);
  if (!importer) {
    report.problems.push("Only a manager imports the old data room.");
    return report;
  }
  if (input.adminToken !== undefined && input.adminToken !== null && input.adminToken.length < 24) report.problems.push("The old admin token is 24 characters or more: the one given is not it.");

  const withLinks = [...new Set(old.invitees.map((i) => i.room))];
  for (const r of withLinks) if (!input.rooms[r]) report.problems.push(`The old room "${r}" has ${old.invitees.filter((i) => i.room === r).length} link(s): say which room here it becomes, --room ${r}=<room id>.`);
  const targets = new Map<string, Target>();
  for (const [o, id] of Object.entries(input.rooms)) {
    const t = await checkRoom(db, importer, o, id, map, report.problems);
    if (t) targets.set(o, t);
  }
  const ledgerRows = await db.select().from(dataRoomLedger).where(and(eq(dataRoomLedger.organisationId, importer.organisationId), eq(dataRoomLedger.source, map.source)));
  const seen = new Map(ledgerRows.map((r) => [`${r.oldTable}:${r.oldKey}`, r]));
  for (const [o, t] of targets) {
    const before = seen.get(`room:${o}`);
    if (before && before.roomId !== t.room.id) report.problems.push(`The old room "${o}" was imported into ${before.roomId} before: import it there again, not into ${t.room.id}.`);
    report.rooms.push({ old: o, roomId: t.room.id, name: t.room.name, links: old.invitees.filter((i) => i.room === o).length });
  }
  if (report.problems.length) return report;

  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`library.data-room-import:${importer.organisationId}:${map.source}`}, 0))`);
      await tx
        .insert(dataRoomImports)
        .values({ organisationId: importer.organisationId, source: map.source, importedBy: importer.id, adminTokenHash: input.adminToken ? tokenHash(input.adminToken) : null })
        .onConflictDoUpdate({
          target: [dataRoomImports.organisationId, dataRoomImports.source],
          set: { lastAt: sql`now()`, importedBy: importer.id, ...(input.adminToken ? { adminTokenHash: tokenHash(input.adminToken) } : {}) },
        });
      const [row] = await tx.select({ hash: dataRoomImports.adminTokenHash }).from(dataRoomImports).where(and(eq(dataRoomImports.organisationId, importer.organisationId), eq(dataRoomImports.source, map.source)));
      report.adminLink = !!row?.hash;

      const ledger = (oldTable: OldTable, oldKey: string, room: RoomRow | null, to: { table: string; key: string } | null, detail: Record<string, unknown> | null) =>
        tx.insert(dataRoomLedger).values({ organisationId: importer.organisationId, source: map.source, oldTable, oldKey, roomId: room?.id ?? null, newTable: to?.table ?? null, newKey: to?.key ?? null, detail });

      for (const [o, t] of targets) {
        if (seen.has(`room:${o}`)) continue;
        const state = old.roomState.find((s) => s.room === o);
        await ledger("room", o, t.room, { table: "rooms", key: t.room.id }, state ? { ndaUnlocked: !!state.nda_unlocked, ndaSignedOn: state.nda_signed_on, updatedAt: at(state.updated_at)?.toISOString() } : null);
      }

      // ------------------------------------------------------------- invitees
      const inviteeOf = new Map<number, { id: string; target: Target }>();
      for (const inv of old.invitees) {
        const target = targets.get(inv.room)!;
        const before = seen.get(`invitee:${inv.id}`);
        if (before) {
          inviteeOf.set(inv.id, { id: before.newKey!, target });
          report.already.invitees++;
          const [here] = await tx.select().from(invitees).where(eq(invitees.id, before.newKey!));
          if (here) {
            const earliest = (a: Date | null, b: Date | null) => (a && b ? (a < b ? a : b) : (a ?? b));
            const latest = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : (a ?? b));
            const next = {
              firstSeenAt: earliest(here.firstSeenAt, at(inv.first_seen_at)),
              lastSeenAt: latest(here.lastSeenAt, at(inv.last_seen_at)),
              alertedAt: here.alertedAt ?? at(inv.alerted_at),
              revokedAt: here.revokedAt ?? at(inv.revoked_at),
            };
            const same = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
            if (!same(next.firstSeenAt, here.firstSeenAt) || !same(next.lastSeenAt, here.lastSeenAt) || !same(next.alertedAt, here.alertedAt) || !same(next.revokedAt, here.revokedAt)) {
              await tx.update(invitees).set(next).where(eq(invitees.id, here.id));
              report.updated++;
            }
          }
          continue;
        }
        if (!TOKEN22.test(inv.token)) {
          skip("a link that is not the old room's 22 characters");
          continue;
        }
        const hash = tokenHash(inv.token);
        if ((await tx.select({ id: invitees.id }).from(invitees).where(eq(invitees.tokenHash, hash))).length) {
          skip("a link already in this install");
          continue;
        }
        const email = (inv.email ?? "").trim().toLowerCase();
        const name = clip(inv.name, 120);
        if (!name || email.length < 3 || email.length > 320 || !email.includes("@")) {
          skip("an invitee with no name or address");
          continue;
        }
        if (!inv.revoked_at && (await tx.select({ id: invitees.id }).from(invitees).where(and(eq(invitees.roomId, target.room.id), eq(invitees.email, email), isNull(invitees.revokedAt)))).length) {
          skip("an address already invited to the room here (revoke one of the two links, then run again)");
          continue;
        }
        const id = newId("inv");
        await tx.insert(invitees).values({
          id,
          organisationId: target.room.organisationId,
          roomId: target.room.id,
          tokenHash: hash,
          legacyToken: true,
          name,
          email,
          role: clip(inv.role, 80),
          fennecContactId: clip(inv.fennec_contact_id, 200),
          createdAt: at(inv.created_at)!,
          firstSeenAt: at(inv.first_seen_at),
          lastSeenAt: at(inv.last_seen_at),
          alertedAt: at(inv.alerted_at),
          revokedAt: at(inv.revoked_at),
        });
        await ledger("invitee", String(inv.id), target.room, { table: "invitees", key: id }, inv.fennec_deal_id ? { fennecDealId: inv.fennec_deal_id } : null);
        inviteeOf.set(inv.id, { id, target });
        report.imported.invitees++;
      }

      // --------------------------------------------------------------- visits
      const visitIn = new Set<string>(ledgerRows.filter((r) => r.oldTable === "session").map((r) => r.oldKey));
      const readsOf = Map.groupBy(old.docReads, (r) => r.session_id);
      const sectionsOf = Map.groupBy(old.sectionReads, (r) => r.session_id);
      for (const s of old.sessions) {
        if (visitIn.has(s.id)) {
          report.already.visits++;
          const [v] = await tx.select({ lastBeatAt: visits.lastBeatAt }).from(visits).where(eq(visits.id, s.id));
          if (v && v.lastBeatAt.getTime() < s.last_beat_at) skip("a visit read on in the old room after it was imported (left as it was imported)");
          continue;
        }
        const who = inviteeOf.get(s.invitee_id);
        if (!who) {
          skip("a visit whose link was not imported");
          continue;
        }
        if (s.finalised_at === null) {
          skip("a visit still open in the old room (run again once it ends, ten minutes after its last beat)");
          continue;
        }
        const { target } = who;
        const reads = readsOf.get(s.id) ?? [];
        const sections = sectionsOf.get(s.id) ?? [];
        const items = new Map<string, { seconds: number; depth: number; first: number; last: number }>();
        for (const r of reads) {
          const key = target.keyOf(r.doc);
          const c = items.get(key);
          if (c) Object.assign(c, { seconds: c.seconds + Number(r.seconds), depth: Math.max(c.depth, Number(r.max_depth)), first: Math.min(c.first, r.first_at), last: Math.max(c.last, r.last_at) });
          else items.set(key, { seconds: Number(r.seconds), depth: Number(r.max_depth), first: r.first_at, last: r.last_at });
        }
        for (const r of sections) if (!items.has(target.keyOf(r.doc))) items.set(target.keyOf(r.doc), { seconds: 0, depth: 0, first: s.started_at, last: s.started_at });
        const parts = new Map<string, number>();
        for (const r of sections) {
          const k = `${target.keyOf(r.doc)}\u0000${r.section}`;
          parts.set(k, (parts.get(k) ?? 0) + Number(r.seconds));
        }
        const inserted = await tx
          .insert(visits)
          .values({
            id: s.id,
            organisationId: target.room.organisationId,
            roomId: target.room.id,
            inviteeId: who.id,
            startedAt: at(s.started_at)!,
            lastBeatAt: at(s.last_beat_at)!,
            lastCountedAt: at(s.last_counted_at ?? s.last_beat_at)!,
            leavingAt: at(s.final_at),
            endedAt: at(s.finalised_at),
            firstItem: s.first_doc ? target.keyOf(s.first_doc) : null,
            lastItem: s.last_doc ? target.keyOf(s.last_doc) : null,
            lastPart: clip(s.last_section, 200),
            browser: clip(s.ua_family, 40) ?? "Browser on other",
            seconds: reads.reduce((n, r) => n + Number(r.seconds), 0),
            quiet: IMPORTED_QUIET,
          })
          .onConflictDoNothing()
          .returning({ id: visits.id });
        if (!inserted.length) {
          skip("a visit already in this install under another import");
          continue;
        }
        for (const [key, c] of items) {
          await tx.insert(visitItems).values({ organisationId: target.room.organisationId, visitId: s.id, itemKey: key, itemId: target.itemOf(key), seconds: c.seconds, maxDepth: Math.min(1, Math.max(0, c.depth)), firstAt: at(c.first)!, lastAt: at(c.last)! });
          if (!target.itemOf(key) && key !== HOME_KEY) report.kept[key] = (report.kept[key] ?? 0) + c.seconds;
        }
        for (const [k, seconds] of parts) {
          const [key, part] = k.split("\u0000") as [string, string];
          await tx.insert(visitPages).values({ organisationId: target.room.organisationId, visitId: s.id, itemKey: key, part: part.slice(0, 200), seconds });
        }
        await ledger("session", s.id, target.room, { table: "visits", key: s.id }, { fennecState: s.fennec_state, fennecActivityId: s.fennec_activity_id, fennecError: s.fennec_error, fennecAttempts: s.fennec_attempts });
        for (const r of reads) await ledger("doc_read", `${s.id}/${r.doc}`, target.room, { table: "visit_items", key: `${s.id}/${target.keyOf(r.doc)}` }, { doc: r.doc, seconds: r.seconds });
        for (const r of sections) await ledger("section_read", `${s.id}/${r.doc}/${r.section}`, target.room, { table: "visit_pages", key: `${s.id}/${target.keyOf(r.doc)}/${r.section}` }, { doc: r.doc, section: r.section, seconds: r.seconds });
        visitIn.add(s.id);
        report.imported.visits++;
        report.imported.visitItems += items.size;
        report.imported.visitPages += parts.size;
      }

      // ------------------------------------------------------------ questions
      const questionOf = new Map<number, string>(ledgerRows.filter((r) => r.oldTable === "question").map((r) => [Number(r.oldKey), r.newKey!]));
      for (const q of old.questions) {
        if (seen.has(`question:${q.id}`)) {
          report.already.questions++;
          continue;
        }
        const who = inviteeOf.get(q.invitee_id);
        if (!who) {
          skip("a question whose link was not imported");
          continue;
        }
        if (q.session_id && !visitIn.has(q.session_id)) {
          skip("a question in a visit not imported yet");
          continue;
        }
        const body = q.body.trim().slice(0, 2000);
        if (!body) {
          skip("an empty question");
          continue;
        }
        const key = who.target.keyOf(q.doc ?? HOME_KEY);
        const id = newId("rqn");
        await tx.insert(roomQuestions).values({ id, organisationId: who.target.room.organisationId, roomId: who.target.room.id, inviteeId: who.id, visitId: q.session_id, itemKey: key, itemId: who.target.itemOf(key), part: clip(q.section, 200), body, createdAt: at(q.created_at)! });
        await ledger("question", String(q.id), who.target.room, { table: "room_questions", key: id }, { doc: q.doc, section: q.section });
        questionOf.set(q.id, id);
        report.imported.questions++;
      }

      // ------------------------------------------------------------- the log
      const secondsOf = new Map(old.sessions.map((s) => [s.id, (readsOf.get(s.id) ?? []).reduce((n, r) => n + Number(r.seconds), 0)]));
      for (const e of old.events) {
        if (seen.has(`event:${e.id}`)) {
          report.already.events++;
          continue;
        }
        const who = inviteeOf.get(e.invitee_id);
        const kind = KINDS[e.kind];
        if (!who || !kind) {
          skip(!who ? "a log row whose link was not imported" : `a log row of a kind Vulpes does not keep (${e.kind.slice(0, 40)})`);
          continue;
        }
        if (e.session_id && !visitIn.has(e.session_id)) {
          skip("a log row of a visit not imported yet");
          continue;
        }
        const { target } = who;
        const key = e.doc ? target.keyOf(e.doc) : null;
        const question = kind === "question" ? old.questions.find((q) => q.session_id === e.session_id && q.invitee_id === e.invitee_id && q.created_at === e.at) : undefined;
        const data =
          kind === "visit" ? { item: key }
          : kind === "view" ? { item: key, version: null, cut: null }
          : kind === "download" ? { cut: null, version: null, via: target.downloadAddress(e.doc ?? "") }
          : kind === "question" ? { item: key, part: e.data, question: question ? (questionOf.get(question.id) ?? null) : null }
          : { seconds: e.session_id ? (secondsOf.get(e.session_id) ?? 0) : 0 };
        const id = newId("rev");
        await tx.insert(roomEvents).values({ id, organisationId: target.room.organisationId, roomId: target.room.id, inviteeId: who.id, itemId: key ? target.itemOf(key) : null, visitId: e.session_id, kind, data, at: at(e.at)! });
        await ledger("event", String(e.id), target.room, { table: "room_events", key: id }, { kind: e.kind, doc: e.doc });
        report.imported.events++;
      }

      // ----------------------------------------------------------- the outbox
      for (const m of old.outbox) {
        if (seen.has(`outbox:${m.id}`)) {
          report.already.outbox++;
          continue;
        }
        let payload: unknown = null;
        try {
          payload = JSON.parse(m.payload);
        } catch {
          payload = null;
        }
        const status = m.done_at ? (m.last_error ? `not sent: ${m.last_error.slice(0, 200)}` : "sent") : NOT_SENT;
        if (m.done_at && !m.last_error) report.outbox.sent++;
        else report.outbox.notSent++;
        await ledger("outbox", String(m.id), null, null, { kind: m.kind, payload, createdAt: at(m.created_at)!.toISOString(), attempts: m.attempts, lastError: m.last_error, doneAt: at(m.done_at)?.toISOString() ?? null, status });
        report.imported.outbox++;
      }

      report.ok = true;
      await tx.update(dataRoomImports).set({ lastReport: { ...report } as unknown as Record<string, unknown> }).where(and(eq(dataRoomImports.organisationId, importer.organisationId), eq(dataRoomImports.source, map.source)));
      await tx.insert(audit).values({ id: newId("aud"), organisationId: importer.organisationId, actorId: importer.id, action: "data_room.import", subjectKind: "data_room", subjectId: map.source, detail: { rooms: report.rooms.map((r) => r.roomId), imported: report.imported } });
      if (input.dryRun) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  return report;
}
