import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { links, pages } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedDocPage } from "@/lib/test/factories";
import { write } from "@/lib/write/test-fixtures";
import { LINKS_LOCK } from "./write";

/**
 * Durability review D8: `writeLinks` deleted the page's own link rows (taking their row
 * locks) BEFORE it took the links locks of the spaces they name, while 0006's trigger takes a space's
 * links lock alone and THEN claims link rows. A version saved with `[[Foo]]` while a page "Foo" was
 * made, renamed or restored in that space could deadlock, and Postgres aborted one of the two.
 */
describe("the links lock order", () => {
  it("lets a version's links and a page named by them be written at the same moment", async () => {
    const s = await seedDocPage();
    expect(await write(s, "See [[Foo]].", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });

    let locked!: () => void;
    const holding = new Promise<void>((r) => (locked = r));
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const foo = newId("pge");
    // R: a page titled "Foo" made in the space, in the trigger's order: the space's links lock first,
    // alone, then the link rows waiting for the title (the insert's trigger takes the lock again).
    const r = getDb().transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${LINKS_LOCK}, hashtext(${s.spaceId}))`);
      locked();
      await gate;
      await tx.insert(pages).values({ id: foo, organisationId: s.organisationId, spaceId: s.spaceId, sortKey: "b0", kind: "doc", title: "Foo" });
    });
    await holding;
    // W: the page's next version, whose links are rewritten meanwhile: it waits for R's lock.
    const w = write(s, "See [[Foo]] again.");
    await new Promise((res) => setTimeout(res, 300));
    go();
    const outcomes = await Promise.allSettled([w, r]);
    const errors = outcomes.flatMap((o) => (o.status === "rejected" ? [String(((o.reason as Error).cause as Error | undefined)?.message ?? (o.reason as Error)?.message ?? o.reason)] : []));
    // Before the fix one of them failed with "deadlock detected".
    expect(errors).toEqual([]);
    expect(outcomes[0]).toMatchObject({ status: "fulfilled", value: { ok: true, version: 2 } });
    expect(await getDb().select({ to: links.toPageId }).from(links).where(eq(links.fromPageId, s.pageId))).toEqual([{ to: foo }]);
  });
});
