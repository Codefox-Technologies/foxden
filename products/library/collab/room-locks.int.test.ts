import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { allSaved, client, collabUp, paragraphs, spawnCollab, storedDoc, type, until, type TestClient } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";

// The room locks' connection dying under the collab service (durability review D7). The locks lived
// on one reserved postgres.js connection that was never replaced: once Postgres dropped it, every
// room lock was silently gone (a sweep or a move elsewhere could take a page open here), and the next
// lock or unlock sent down it threw inside postgres.js, uncaught, and the process exited. Now the
// rooms close when it goes, their clients reconnect, and the locks are taken again on a new one.
const PORT = Number(process.env.COLLAB_TEST_PORT || 3485);

/** The backends holding a page's room lock (collab/sweep.ts), by pid. */
async function holders(pageId: string): Promise<number[]> {
  const rows = await getDb().execute<{ pid: number }>(sql`
    SELECT pid FROM pg_locks
     WHERE locktype = 'advisory' AND granted AND objsubid = 1
       AND ((classid::bigint << 32) | objid::bigint) = hashtextextended(${`library-room:${pageId}`}, 0)`);
  return rows.map((r) => r.pid);
}

describe("the room locks' connection", () => {
  it("is replaced when Postgres drops it: the service lives, its rooms reopen holding their locks, and nothing is lost", async () => {
    const s = await seedDocPage();
    const t = await seedDocPage();
    const url = `ws://127.0.0.1:${PORT}/collab`;
    const collab = spawnCollab({ COLLAB_PORT: String(PORT), GIT_SHA: "locks-test" });
    const clients: TestClient[] = [];
    try {
      await collabUp(PORT);
      const a = client(url, s);
      clients.push(a);
      await allSaved([a]);
      type(a.provider.doc, "before the drop");
      await allSaved([a]);
      const [pid] = await holders(s.pageId);
      expect(pid).toBeDefined();

      await getDb().execute(sql`SELECT pg_terminate_backend(${pid!})`);
      // Another page opens (its lock is taken), and the open one is let go and taken again.
      const b = client(url, t);
      clients.push(b);
      await allSaved([a, b]);
      await until(async () => (await holders(s.pageId)).length === 1 && (await holders(t.pageId)).length === 1, 10_000, "both locks held again");
      expect(await holders(s.pageId)).not.toContain(pid);

      type(a.provider.doc, "after the drop");
      type(b.provider.doc, "on the other page");
      await allSaved([a, b]);
      expect(paragraphs(await storedDoc(s.pageId))).toEqual(["before the drop", "after the drop"]);
      expect(paragraphs(await storedDoc(t.pageId))).toEqual(["on the other page"]);
      if (collab.child.exitCode !== null) console.error(collab.stderr.join("").slice(-1500));
      expect(collab.child.exitCode).toBeNull();
    } finally {
      for (const c of clients) c.provider.destroy();
      collab.child.kill("SIGKILL");
      await collab.exited;
    }
  }, 60_000);
});
