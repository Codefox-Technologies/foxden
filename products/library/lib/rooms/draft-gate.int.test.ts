/**
 * A draft is a shut door, not a label (the rooms security review, finding 11; migration 0096), against
 * the database. Two halves, and the second is the one that protects people already holding links:
 *
 * 1. **A room made now and never published is unreachable.** Nobody is invited to it, it takes no way in, and no link
 *    of it answers on any route, even where its rows are forced to say otherwise. Published, it opens.
 * 2. **A room from before publishing was a step answers exactly as it did.** Rooms shaped like the ones production
 *    holds (people named with live links, a company-domain room with its join link, a room an agent holds, a closed
 *    room; `published_at` NULL on every one) are put in a database that stops before 0096, migrated through 0096,
 *    and read with today's code: 0096 rewrites none of their rows, and each link answers as it did.
 */
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, type Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { invitees, rooms } from "@/lib/db/schema";
import { asBefore0096, seedRoomWorld, type RoomWorld } from "@/lib/test/rooms";
import { roomRedirect, tokenHash } from "./aliases";
import { roomFacts } from "./builder";
import { invite, inviteMany, joinRoom, newInviteeLink, sendInvitations } from "./invitees";
import { addItem } from "./items";
import { createRoom, makeJoinLink, PUBLISH_FIRST, publishRoom, roomById, roomIsOut, roomLinkAgain, setAllowedDomains, setRoomAccess, updateRoomSettings } from "./rooms";
import { liveInvitee, openVisit, visitRoom } from "./visitor";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
const tokenOf = (link: string) => link.split("/").filter(Boolean).pop()!;
const mint = () => randomBytes(32).toString("base64url");

let w: RoomWorld;
beforeEach(async () => {
  w = await seedRoomWorld();
});

/** A person's row put straight into a room, with a link nobody was given by the product: what a draft must not answer at. */
async function forcedInvitee(roomId: string, email: string): Promise<{ id: string; token: string }> {
  const token = mint();
  const id = `inv_forced_${createHash("sha256").update(token).digest("hex").slice(0, 12)}`;
  await db().insert(invitees).values({ id, organisationId: w.org.id, roomId, tokenHash: tokenHash(token), name: "Forced", email });
  return { id, token };
}

describe("a room made now and never published", () => {
  it("is marked a draft, and takes no person and no way in: each is refused with the same plain words, and nothing is made", async () => {
    const roomId = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Draft", preparedFor: null });
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const room = (await roomById(db(), roomId))!;
    expect(room).toMatchObject({ opensOnPublish: true, publishedAt: null, held: null });
    expect(roomIsOut(room)).toBe(false);
    await setAllowedDomains(db(), w.owner, roomId, "apex.test");
    await expect(invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false })).rejects.toThrow(PUBLISH_FIRST);
    await expect(inviteMany(db(), w.owner, roomId, "Willem <willem@apex.test>")).rejects.toThrow(PUBLISH_FIRST);
    await expect(setRoomAccess(db(), w.owner, roomId, "open")).rejects.toThrow(PUBLISH_FIRST);
    await expect(setRoomAccess(db(), w.owner, roomId, "domain")).rejects.toThrow(PUBLISH_FIRST);
    await expect(updateRoomSettings(db(), w.owner, roomId, { selfInvite: true })).rejects.toThrow(PUBLISH_FIRST);
    await expect(makeJoinLink(db(), w.owner, roomId)).rejects.toThrow(PUBLISH_FIRST);
    const forced = await forcedInvitee(roomId, "forced@apex.test");
    await expect(sendInvitations(db(), w.owner, roomId, [forced.id])).rejects.toThrow(PUBLISH_FIRST);
    await expect(newInviteeLink(db(), w.owner, forced.id, { send: false })).rejects.toThrow(PUBLISH_FIRST);
    expect(await db().select({ id: invitees.id }).from(invitees).where(eq(invitees.roomId, roomId))).toHaveLength(1);
    expect(await roomById(db(), roomId)).toMatchObject({ openLink: null, selfInvite: false, joinTokenHash: null, publishedAt: null });
  });

  it("answers at no link on any route, even with its rows forced open; published, each link opens", async () => {
    const roomId = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Draft", preparedFor: null });
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const person = await forcedInvitee(roomId, "forced@apex.test");
    const join = mint();
    await db().update(rooms).set({ openLink: true, joinTokenHash: tokenHash(join) }).where(eq(rooms.id, roomId));
    const room = async () => (await roomById(db(), roomId))!;
    // A person's link, the room's own link, the frame routes' lookup, the old addresses' redirect, and both ways of joining.
    expect((await visitRoom(db(), person.token, undefined)).step).toBe("gone");
    expect(await openVisit(db(), person.token, undefined)).toBeNull();
    expect((await visitRoom(db(), join, undefined)).step).toBe("gone");
    expect(await liveInvitee(db(), w.org.id, person.id)).toBeNull();
    expect(await roomRedirect(db(), `/r/${person.token}`, "")).toBeNull();
    expect(await roomRedirect(db(), `/r/${join}`, "")).toBeNull();
    expect(await db().transaction(async (tx) => joinRoom(tx, await room(), "dana@globex.test", "Dana", new Date(), "open"))).toMatchObject({ ok: false });
    await db().update(rooms).set({ openLink: null, selfInvite: true, allowedDomains: ["apex.test"] }).where(eq(rooms.id, roomId));
    expect((await visitRoom(db(), join, undefined)).step).toBe("gone");
    expect(await db().transaction(async (tx) => joinRoom(tx, await room(), "zia@apex.test", "Zia"))).toMatchObject({ ok: false });
    expect(await db().select({ id: invitees.id }).from(invitees).where(eq(invitees.roomId, roomId))).toHaveLength(1);

    // Published by a person: the same rows now answer, and people can be added.
    // The link it has is kept as it is (people may hold it); it was never sealed, so there is none to hand back.
    expect(await publishRoom(db(), w.owner, roomId, "open", await roomFacts(db(), await room()))).toBeNull();
    expect((await room()).joinTokenHash).toBe(tokenHash(join));
    expect(roomIsOut(await room())).toBe(true);
    expect((await visitRoom(db(), person.token, undefined)).step).toBe("open");
    expect(await liveInvitee(db(), w.org.id, person.id)).not.toBeNull();
    expect((await visitRoom(db(), join, undefined)).step).toBe("join");
    expect(await roomRedirect(db(), `/r/${person.token}`, "")).toBe(`/r/${person.token}/`);
    const willem = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    expect((await visitRoom(db(), tokenOf(willem.link), undefined)).step).toBe("open");
  });

  it("the test rooms that stand in for older ones are exactly a room without the mark", async () => {
    const roomId = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Older", preparedFor: null }));
    expect(await roomById(db(), roomId)).toMatchObject({ opensOnPublish: null, publishedAt: null });
  });
});

describe("rooms from before publishing was a step, across 0096", () => {
  const MIGRATIONS = path.join(process.cwd(), "lib/db/migrations");
  const SCRATCH = `library_migration_0096_${process.pid}`;
  const scratchUrl = () => Object.assign(new URL(process.env.DATABASE_URL!), { pathname: `/${SCRATCH}` }).toString();
  const quiet = { max: 2, onnotice: () => {} };

  afterAll(async () => {
    const admin = postgres(process.env.DATABASE_URL!, quiet);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.end();
  });

  async function columnsOf(sql: postgres.Sql): Promise<Map<string, string[]>> {
    const rows = await sql`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'schema_migrations' ORDER BY table_name, ordinal_position`;
    const out = new Map<string, string[]>();
    for (const r of rows) out.set(r.table_name as string, [...(out.get(r.table_name as string) ?? []), r.column_name as string]);
    return out;
  }

  /** Every table's rows on these columns, counted and hashed. */
  async function sums(sql: postgres.Sql, columns: Map<string, string[]>): Promise<Record<string, { rows: number; md5: string }>> {
    const out: Record<string, { rows: number; md5: string }> = {};
    for (const [t, cols] of columns) {
      const [r] = await sql.unsafe(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '')) AS h FROM (SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM "${t}") x`);
      out[t] = { rows: r!.n as number, md5: r!.h as string };
    }
    return out;
  }

  it("0096 rewrites none of their rows, and every link answers as it did: named people, a domain's join link, a held room, a closed room", async () => {
    const old = (name: string) => createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name, preparedFor: null }).then((id) => asBefore0096(id));
    // People named, each with a live link (the old data room's rooms, and every room invited to since).
    const named = await old("Named");
    await addItem(db(), w.owner, named, { pageId: w.doc, version: "latest" });
    const willem = await invite(db(), w.owner, named, { name: "Willem", email: "willem@apex.test", send: false });
    const zia = await invite(db(), w.owner, named, { name: "Zia", email: "zia@apex.test", send: false });
    // A company-domain room people invite themselves to through its join link, with someone already in.
    const domain = await old("Domain");
    await addItem(db(), w.owner, domain, { pageId: w.doc, version: "latest" });
    await setAllowedDomains(db(), w.owner, domain, "apex.test");
    const joinLink = (await setRoomAccess(db(), w.owner, domain, "domain"))!;
    const ravi = await invite(db(), w.owner, domain, { name: "Ravi", email: "ravi@apex.test", send: false });
    // A room an agent prepared and holds: nobody outside opens it, whatever rows it has.
    const held = await old("Held");
    await db().update(rooms).set({ held: true, preparedBy: w.owner.id, preparedAs: "draft" }).where(eq(rooms.id, held));
    const inHeld = await forcedInvitee(held, "held@apex.test");
    // A room past its closing day.
    const closed = await old("Closed");
    await addItem(db(), w.owner, closed, { pageId: w.doc, version: "latest" });
    const thandi = await invite(db(), w.owner, closed, { name: "Thandi", email: "thandi@apex.test", send: false });
    await db().update(rooms).set({ expiresAt: new Date(Date.now() - 86_400_000) }).where(eq(rooms.id, closed));
    const all = [named, domain, held, closed];
    for (const id of all) expect(await roomById(db(), id), "never published, and from before 0096").toMatchObject({ publishedAt: null, opensOnPublish: null });

    /** How every link of these rooms answers, read from `at`. */
    const answers = async (at: Db) => ({
      willem: (await visitRoom(at, tokenOf(willem.link), undefined)).step,
      zia: (await visitRoom(at, tokenOf(zia.link), undefined)).step,
      willemFrames: !!(await liveInvitee(at, w.org.id, willem.inviteeId)),
      willemOldAddress: await roomRedirect(at, `/r/${tokenOf(willem.link)}`, ""),
      ravi: (await visitRoom(at, tokenOf(ravi.link), undefined)).step,
      join: await visitRoom(at, tokenOf(joinLink), undefined).then((v) => (v.step === "join" ? `join, open: ${v.open}` : v.step)),
      joinOldAddress: await roomRedirect(at, `/r/${tokenOf(joinLink)}`, ""),
      held: (await visitRoom(at, inHeld.token, undefined)).step,
      heldFrames: !!(await liveInvitee(at, w.org.id, inHeld.id)),
      closed: (await visitRoom(at, tokenOf(thandi.link), undefined)).step,
      closedFrames: !!(await liveInvitee(at, w.org.id, thandi.inviteeId)),
    });
    const expected = {
      willem: "open",
      zia: "open",
      willemFrames: true,
      willemOldAddress: `/r/${tokenOf(willem.link)}/`,
      ravi: "open",
      join: "join, open: false",
      joinOldAddress: `/r/${tokenOf(joinLink)}/`,
      held: "gone",
      heldFrames: false,
      closed: "closed",
      closedFrames: false,
    };
    expect(await answers(db())).toEqual(expected);

    // A database that stops before 0096, holding these rows on every column it has.
    const admin = postgres(process.env.DATABASE_URL!, quiet);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${SCRATCH}`);
    const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    const scratch = postgres(scratchUrl(), quiet);
    try {
      for (const f of files.filter((f) => f < "0096")) await scratch.unsafe(readFileSync(path.join(MIGRATIONS, f), "utf8"));
      const columns = await columnsOf(scratch);
      expect(columns.get("rooms")).not.toContain("opens_on_publish");
      const generated = new Set((await scratch`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND is_generated = 'ALWAYS'`).map((r) => `${r.table_name}.${r.column_name}`));
      await scratch.begin(async (tx) => {
        await tx.unsafe("SET LOCAL session_replication_role = replica");
        for (const t of columns.keys()) {
          const where = t === "organisations" ? "id" : columns.get(t)!.includes("organisation_id") ? "organisation_id" : null;
          if (!where) continue;
          const [r] = await admin.unsafe(`SELECT coalesce(json_agg(t), '[]')::text AS rows FROM "${t}" t WHERE ${where} = ANY($1::text[])`, [[w.org.id]]);
          const cols = columns.get(t)!.filter((c) => !generated.has(`${t}.${c}`)).map((c) => `"${c}"`).join(", ");
          await tx.unsafe(`INSERT INTO "${t}" (${cols}) OVERRIDING SYSTEM VALUE SELECT ${cols} FROM json_populate_recordset(null::"${t}", $1::text::json)`, [r!.rows as string]);
        }
      });
      const was = await sums(scratch, columns);
      expect(was.rooms!.rows).toBe(all.length);
      expect(was.invitees!.rows).toBe(5);

      // Migrated on through 0096 (and anything after it).
      for (const f of files.filter((f) => f >= "0096")) await scratch.unsafe(readFileSync(path.join(MIGRATIONS, f), "utf8"));
      // No row of any table reads differently on the columns it had.
      expect(await sums(scratch, columns)).toEqual(was);
      // Nothing marks an old room published, or a draft: what 0096 adds is unset on every row there was.
      const migrated = await scratch`SELECT id, published_at, opens_on_publish, front_draft_page_id FROM rooms`;
      expect(migrated).toHaveLength(all.length);
      for (const r of migrated) expect({ ...r }).toEqual({ id: r.id, published_at: null, opens_on_publish: null, front_draft_page_id: null });
      expect((await scratch`SELECT count(*)::int AS n FROM room_items WHERE by_keeping_up IS NOT NULL`)[0]!.n).toBe(0);
      expect((await scratch`SELECT count(*)::int AS n FROM room_publications WHERE by_keeping_up IS NOT NULL`)[0]!.n).toBe(0);

      // Today's code, reading the migrated rows: every link answers as it did.
      const after = drizzle(scratch, { schema }) as unknown as Db;
      expect(await answers(after)).toEqual(expected);
      // The ways in still take people: a colleague at the allowed domain joins through the join link once their address is checked.
      const [domainRoom] = await after.select().from(rooms).where(eq(rooms.id, domain));
      expect(roomIsOut(domainRoom!)).toBe(true);
      const joined = await after.transaction((tx) => joinRoom(tx, domainRoom!, "newcomer@apex.test", "Newcomer"));
      expect(joined.ok).toBe(true);
      if (joined.ok) expect((await visitRoom(after, joined.token, undefined)).step).toBe("open");
      // And their managers still invite people and read the join link, with no publishing asked of them first.
      const more = await invite(after, w.owner, named, { name: "Ana", email: "ana@apex.test", send: false });
      expect((await visitRoom(after, tokenOf(more.link), undefined)).step).toBe("open");
      expect(await roomLinkAgain(after, w.owner, domain)).toBe(joinLink);
      // A room made after the migration, in the same database, is a shut draft beside them.
      const fresh = await createRoom(after, w.owner, { spaceId: w.space.id, preset: "deal", name: "Made after", preparedFor: null });
      await expect(invite(after, w.owner, fresh, { name: "Ana", email: "ana@apex.test", send: false })).rejects.toThrow(PUBLISH_FIRST);
      expect((await after.select({ n: rooms.opensOnPublish }).from(rooms).where(and(eq(rooms.id, fresh))))[0]!.n).toBe(true);
    } finally {
      await scratch.end();
      await admin.end();
    }
  });
});
