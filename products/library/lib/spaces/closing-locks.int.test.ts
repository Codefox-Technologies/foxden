/**
 * The locks a space's closing and a new page share (the spaces and rooms review, second round), against the database:
 * a page cannot land in a space archived at the same moment, and two closers stopped by the database for one another
 * are told so in words.
 */
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { getDb, type Db } from "@/lib/db/client";
import { pages, spaces } from "@/lib/db/schema";
import { TRASH_DAYS } from "@/lib/pages/queries";
import { insertPage } from "@/lib/pages/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { ARCHIVED_WORDS, SpaceClosedError } from "@/lib/write/access";
import { archiveSpace, CLOSING_AT_ONCE, deleteSpace, removeDeletedSpaces, stoppedForAnother } from "./lifecycle";

const db = () => getDb();

describe("a new page and an archive at the same moment", () => {
  it("the page waits for the archive, then finds the space closed: it never lands in an archived space", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org, { name: "Ada Lovelace" });
    const space = await seedSpace(org, { visibility: "private", members: [[owner.id, "manage"]] });
    const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    const watch = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const hasRow = new Promise<void>((r) => (locked = r));
      // An archive under way: the space's row is held, and it is about to be marked archived.
      const archiving = other.begin(async (tx) => {
        await tx`SELECT 1 FROM spaces WHERE id = ${space.id} FOR UPDATE`;
        locked();
        await held;
        await tx`UPDATE spaces SET archived_at = now(), archived_by = ${owner.id} WHERE id = ${space.id}`;
      });
      await hasRow;
      const making = db()
        .transaction((tx) => insertPage(tx, { organisationId: org.id, spaceId: space.id, parentId: null, title: "Made at the last moment", kind: "doc" }))
        .then(
          (id) => ({ made: id }),
          (e: unknown) => ({ refused: e }),
        );
      let waited = false;
      for (let k = 0; k < 200 && !waited; k++) {
        const [r] = await watch`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE NOT l.granted AND a.datname = current_database()`;
        waited = (r!.n as number) > 0;
        if (!waited) await new Promise((done) => setTimeout(done, 25));
      }
      release();
      await archiving;
      const done = await making;
      expect(waited, "the new page waits for the space's row").toBe(true);
      expect("refused" in done && done.refused).toBeInstanceOf(SpaceClosedError);
      expect("refused" in done && (done.refused as Error).message).toBe(ARCHIVED_WORDS);
    } finally {
      await other.end();
      await watch.end();
    }
    expect(await db().select({ id: pages.id }).from(pages).where(eq(pages.spaceId, space.id))).toHaveLength(0);
  });
});

describe("a transaction the database stopped for another", () => {
  it("is known by its code wherever the driver's error sits, and nothing else is", () => {
    const pg = (code: string) => Object.assign(new Error("pg"), { code });
    expect(stoppedForAnother(pg("40P01"))).toBe(true);
    expect(stoppedForAnother(pg("40001"))).toBe(true);
    // drizzle wraps the driver's error: the code is on its cause.
    expect(stoppedForAnother(new Error("Failed query", { cause: pg("40P01") }))).toBe(true);
    expect(stoppedForAnother(pg("23505"))).toBe(false);
    expect(stoppedForAnother(new Error("no"))).toBe(false);
    expect(stoppedForAnother(null)).toBe(false);
  });
});

/** A database whose first `fail` transactions are stopped as the database stops one side of a deadlock, before anything runs; the rest go through. */
function stoppedFirst(real: Db, fail: number): { db: Db; tried: () => number } {
  let n = 0;
  const db = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop !== "transaction") return Reflect.get(target, prop, receiver);
      return (...args: Parameters<Db["transaction"]>) => {
        n++;
        // As drizzle hands on what the driver threw: the code is on the cause.
        if (n <= fail) return Promise.reject(new Error("Failed query", { cause: Object.assign(new Error("deadlock detected"), { code: "40P01" }) }));
        return target.transaction(...args);
      };
    },
  });
  return { db, tried: () => n };
}

describe("a closer the database stops for another", () => {
  it("goes round again on the screen's path and closes the space; stopped every time, it is refused in words and nothing is changed", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org, { name: "Ada Lovelace" });
    const space = await seedSpace(org, { visibility: "private", name: "Handbook", members: [[owner.id, "manage"]] });
    // Stopped twice, then let through: the archive happens, on the third try.
    const twice = stoppedFirst(db(), 2);
    expect(await archiveSpace(twice.db, owner, space.id)).toMatchObject({ changed: true });
    expect(twice.tried()).toBe(3);
    expect((await db().select({ at: spaces.archivedAt }).from(spaces).where(eq(spaces.id, space.id)))[0]!.at).not.toBeNull();
    // Stopped every time: a refusal that says to try again, never the driver's error, and the space is as it was.
    const other = await seedSpace(org, { visibility: "private", name: "Policies", members: [[owner.id, "manage"]] });
    const always = stoppedFirst(db(), 99);
    await expect(archiveSpace(always.db, owner, other.id)).rejects.toThrow(CLOSING_AT_ONCE);
    expect(always.tried()).toBe(5);
    expect((await db().select({ at: spaces.archivedAt }).from(spaces).where(eq(spaces.id, other.id)))[0]!.at).toBeNull();
    // Any other failure is not swallowed as one of these.
    const broken = new Proxy(db(), { get: (t, p, r) => (p === "transaction" ? () => Promise.reject(new Error("the disk is full")) : Reflect.get(t, p, r)) });
    await expect(archiveSpace(broken, owner, other.id)).rejects.toThrow("the disk is full");
  });
});

describe("the final removal of a deleted space", () => {
  it("takes the space's row before its tree lock, the order every writer and closer keeps", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org, { name: "Ada Lovelace" });
    const space = await seedSpace(org, { visibility: "private", name: "Gone", members: [[owner.id, "manage"]] });
    await deleteSpace(db(), owner, space.id);
    await db().execute(sql`UPDATE spaces SET deleted_at = now() - make_interval(days => ${TRASH_DAYS + 1}) WHERE id = ${space.id}`);
    const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    const watch = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const hasRow = new Promise<void>((r) => (locked = r));
      // Someone holds the space's row. The removal must be waiting for it holding no tree lock of its own.
      const holding = other.begin(async (tx) => {
        await tx`SELECT 1 FROM spaces WHERE id = ${space.id} FOR UPDATE`;
        locked();
        await held;
      });
      await hasRow;
      const removing = removeDeletedSpaces(db());
      let waiting: Array<{ pid: number; advisory: number }> = [];
      for (let k = 0; k < 200 && !waiting.length; k++) {
        waiting = (await watch`
          SELECT w.pid, (SELECT count(*)::int FROM pg_locks h WHERE h.pid = w.pid AND h.locktype = 'advisory' AND h.granted) AS advisory
            FROM pg_locks w JOIN pg_stat_activity a ON a.pid = w.pid
           WHERE NOT w.granted AND a.datname = current_database()`) as unknown as Array<{ pid: number; advisory: number }>;
        if (!waiting.length) await new Promise((done) => setTimeout(done, 25));
      }
      release();
      await holding;
      expect(waiting.length, "the removal waits for the space's row").toBeGreaterThan(0);
      expect(waiting.every((w) => w.advisory === 0), "and holds no tree lock while it waits").toBe(true);
      expect((await removing).removed).toContain(space.id);
    } finally {
      await other.end();
      await watch.end();
    }
  });
});
