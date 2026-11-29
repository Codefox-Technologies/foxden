import { afterEach, describe, expect, it } from "vitest";
import type { CollabService } from "@/collab/service";
import { getDb } from "@/lib/db/client";
import { allSaved, client, sleep, startService, type, until, type TestClient } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";
import { moveToSpace } from "./move";
import { createSessionHooks } from "./session";
import { addSpace, stateOf, versionRows, write } from "./test-fixtures";

/**
 * Moving a page that is open (durability review D6). §8.1 promises a move never takes a page someone
 * has open, and "open" was read from `doc_state.state`, which says whether a session is live, not
 * whether the page is on a screen: a page whose session was ended while a browser still had it open
 * moved under it, and a move without its history rewrote the log and reset the editor ("purged,
 * reload"), dropping what was being typed. The move now asks the room locks (collab/sweep.ts).
 */
const services: CollabService[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.provider.destroy();
  for (const s of services.splice(0)) await s.drain().catch(() => {});
});

describe("moving a page that is open", () => {
  it("refuses while a browser has the page open, after the idle cut and even with its session ended", async () => {
    const s = await seedDocPage();
    expect(await write(s, "Hello.", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
    const dest = await addSpace(s.organisationId, { members: [[s.userId, "manage"]] });
    const hooks = createSessionHooks(getDb());
    const started = await startService({ hooks, idleMs: 400 });
    services.push(started.service);
    const browser = client(started.url, s);
    clients.push(browser);
    await allSaved([browser]);
    type(browser.provider.doc, "typed in the session");
    await allSaved([browser]);
    const move = () => moveToSpace({ person: { id: s.userId, organisationId: s.organisationId, role: "admin", kind: "person" }, pageId: s.pageId, spaceId: dest, withHistory: false, waitMs: 0 }, getDb());

    // Nobody types for the idle period: a version is cut, still on screen.
    await until(async () => (await versionRows(s.pageId)).length === 2, 10_000, "the idle cut");
    expect(await move()).toMatchObject({ ok: false, reason: "open" });

    // The session ended behind the room's back (the page reads idle): the room's lock still refuses.
    await hooks.end(s.pageId, { authorIds: [s.userId] });
    expect(await stateOf(s.pageId)).toMatchObject({ state: "idle" });
    expect(await move()).toMatchObject({ ok: false, reason: "open" });
    await sleep(500);
    expect(browser.provider.snapshot.status).toBe("saved");

    // Once the browser has gone and its room closed, it moves.
    browser.provider.destroy();
    await until(() => started.service.metrics().pages === 0, 10_000, "the room closed");
    expect(await move()).toMatchObject({ ok: true });
  });
});
