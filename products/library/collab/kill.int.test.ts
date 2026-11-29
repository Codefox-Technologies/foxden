import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { spaceMembers, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { allSaved, answers, client, collabUp, duplicateStructs, holds, paragraphs, sleep, spawnCollab, storedDoc, type, until, type TestClient } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";

// The collab service as it runs in production, its own process, killed with SIGKILL at random points
// in bursts of edits from several editors, and started again. COLLAB_KILL_ITERATIONS sets how many
// kills (CI runs the default); COLLAB_TEST_PORT where it listens.
const ITERATIONS = Number(process.env.COLLAB_KILL_ITERATIONS || 8);
const PORT = Number(process.env.COLLAB_TEST_PORT || 3485);
describe("the collab service, killed", () => {
  it(
    `loses nothing acknowledged across ${ITERATIONS} kill -9s mid-burst, replays the rest, and duplicates nothing`,
    async () => {
      const s = await seedDocPage();
      const second = newId("usr");
      await getDb().insert(users).values({ id: second, organisationId: s.organisationId, email: `${second.toLowerCase()}@x.test`, name: "Second", role: "member" });
      await getDb().insert(spaceMembers).values({ organisationId: s.organisationId, spaceId: s.spaceId, userId: second, spaceRight: "edit" });
      const url = `ws://127.0.0.1:${PORT}/collab`;
      const env = { COLLAB_PORT: String(PORT), GIT_SHA: "kill-test" };
      let collab = spawnCollab(env);
      await collabUp(PORT);
      const team: TestClient[] = [client(url, s), client(url, { ...s, userId: second }), client(url, s)];
      try {
        await allSaved(team);

        const typed: string[] = [];
        let typing = true;
        const typists = team.map(async (c, i) => {
          for (let k = 0; typing; k++) {
            const marker = `c${i}-${k}`;
            typed.push(marker);
            type(c.provider.doc, marker);
            await sleep(2 + Math.random() * 12);
          }
        });

        let unackedAtKills = 0;
        for (let round = 0; round < ITERATIONS; round++) {
          // Every editor back and typing live, then the kill lands somewhere in the burst.
          await until(() => team.every((c) => ["saved", "saving"].includes(c.provider.snapshot.status)), 30_000, "every editor reconnected");
          await sleep(100 + Math.random() * 500);
          unackedAtKills += team.reduce((n, c) => n + c.net.inFlight(), 0);
          collab.child.kill("SIGKILL");
          await collab.exited;
          expect(await answers(PORT)).toBe(false); // the server itself died, not a wrapper around it
          await sleep(Math.random() * 400);
          collab = spawnCollab(env);
          await collabUp(PORT);
        }
        await sleep(500);
        typing = false;
        await Promise.all(typists);
        await allSaved(team, 60_000);
        await until(() => team.every((c) => paragraphs(c.provider.doc).length === typed.length), 10_000, "every edit on every client");

        const stored = await storedDoc(s.pageId);
        const acked = team.flatMap((c) => c.net.ledger.acked);
        const lost = acked.filter((u) => !holds(stored, u));
        const kept = paragraphs(stored);
        console.log(
          `kill test: ${ITERATIONS} kills, ${typed.length} edits, ${acked.length} acknowledged updates, ${unackedAtKills} unacknowledged at the kills, ${lost.length} acknowledged lost`,
        );
        expect(lost).toHaveLength(0); // every acknowledged update is in the database
        expect(kept.slice().sort()).toEqual(typed.slice().sort()); // every edit, acknowledged or replayed, exactly once
        for (const c of team) expect(paragraphs(c.provider.doc)).toEqual(kept);
        expect(await duplicateStructs(s.pageId)).toBe(0);
      } catch (err) {
        console.error(collab.stderr.join(""));
        throw err;
      } finally {
        for (const c of team) c.provider.destroy();
        collab.child.kill("SIGTERM");
        await collab.exited;
      }
    },
    ITERATIONS * 15_000 + 120_000,
  );
});
