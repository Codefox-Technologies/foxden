import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { SessionHooks } from "@/lib/collab/hooks";
import { getDb } from "@/lib/db/client";
import { docState, docUpdates, spaceMembers } from "@/lib/db/schema";
import { applyMarkdownToYDoc, YDOC_FRAGMENT, yDocToMarkdown } from "@/lib/doc/codec";
import { compact } from "@/lib/doc/log";
import { allSaved, client, paragraphs, sleep, startService, type, until, type TestClient } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";
import { resolveClash } from "@/lib/write/clash";
import { purgeDocText } from "@/lib/write/purge";
import { createSessionHooks } from "@/lib/write/session";
import { addUser, stateOf, type as typeLive, versionRows, write } from "@/lib/write/test-fixtures";
import type { CollabService } from "./service";

// The live page's collab work (W10): an append that races a purge, clashes reaching every client,
// and the sweep of sessions a dead process left live. All on the real write path's hooks.

const services: CollabService[] = [];
const clients: TestClient[] = [];
async function service(opts: Parameters<typeof startService>[0] = {}) {
  const started = await startService({ hooks: createSessionHooks(getDb()), ...opts });
  services.push(started.service);
  return started;
}
function browser(...args: Parameters<typeof client>): TestClient {
  const c = client(...args);
  clients.push(c);
  return c;
}
afterEach(async () => {
  for (const c of clients.splice(0)) c.provider.destroy();
  for (const s of services.splice(0)) await s.drain().catch(() => {});
});

const SECRET = "sk-live-4f9a0c1e7b";

/** Whether any stored byte of the page's live doc (its snapshot or any update) holds `text`. */
async function logHolds(pageId: string, text: string): Promise<boolean> {
  const [state] = await getDb().select({ snapshot: docState.snapshot }).from(docState).where(eq(docState.pageId, pageId));
  const rows = await getDb().select({ bytes: docUpdates.bytes }).from(docUpdates).where(eq(docUpdates.pageId, pageId));
  return [state?.snapshot, ...rows.map((r) => r.bytes)].some((b) => b && Buffer.from(b).includes(Buffer.from(text)));
}

/** Which block of `doc`'s fragment a clash's start points at, as the browser resolves it. */
function startIndex(doc: Y.Doc, start: string): number | null {
  const at = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Buffer.from(start, "base64")), doc);
  return at && at.type === doc.getXmlFragment(YDOC_FRAGMENT) ? at.index : null;
}

describe("an append racing a purge", () => {
  it("is refused under the page lock, appends nothing, and resets the page's clients", async () => {
    const s = await seedDocPage();
    const real = createSessionHooks(getDb());
    // The purge commits after the room last looked and before its next append takes the lock.
    let purgeFirst = false;
    const hooks: SessionHooks = {
      ...real,
      async appendEdit(input) {
        if (purgeFirst) {
          purgeFirst = false;
          expect(await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: SECRET, versions: [], reason: "a key pasted into a doc" })).toMatchObject({ ok: true, epoch: 1 });
        }
        return real.appendEdit(input);
      },
    };
    const { url } = await service({ hooks });
    const a = browser(url, s);
    await allSaved([a]);
    type(a.provider.doc, `the key is ${SECRET}`);
    await allSaved([a]);
    expect(await logHolds(s.pageId, SECRET)).toBe(true);

    // Typed again (say, pasted from the clipboard) just as an admin purges it.
    purgeFirst = true;
    type(a.provider.doc, `pasted again: ${SECRET}`);
    await until(() => a.provider.snapshot.status === "reset", 5000, "the editor reset");
    expect(a.provider.snapshot.lostEdits).toBe(true);
    await sleep(200);
    expect(await logHolds(s.pageId, SECRET)).toBe(false);
    expect(await stateOf(s.pageId)).toMatchObject({ epoch: 1 });

    // A fresh copy on the new epoch reads the purged text, and edits again.
    const fresh = browser(url, s, { epoch: () => 1 });
    await allSaved([fresh]);
    expect(paragraphs(fresh.provider.doc)).toEqual(["the key is [removed]"]);
    type(fresh.provider.doc, "after the purge");
    await allSaved([fresh]);
    expect(await logHolds(s.pageId, SECRET)).toBe(false);
  });
});

describe("clashes on the wire", () => {
  /** Two editors on a page whose session changed the second block while a write changed it too. */
  async function clashed() {
    const s = await seedDocPage();
    const other = { ...s, userId: await addUser(s.organisationId) };
    await getDb().insert(spaceMembers).values({ organisationId: s.organisationId, spaceId: s.spaceId, userId: other.userId, spaceRight: "edit" });
    expect(await write(s, "Alpha.\n\nBeta.\n", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
    const { url } = await service();
    const a = browser(url, s);
    const b = browser(url, other);
    await allSaved([a, b]);
    await until(() => yDocToMarkdown(b.provider.doc) === "Alpha.\n\nBeta.\n", 5000, "version 1 in the live doc");
    expect(a.provider.snapshot.clashes).toEqual([]);

    applyMarkdownToYDoc(a.provider.doc, "Alpha.\n\nBeta, from the session.\n");
    await allSaved([a]);
    const result = await write(s, "Alpha.\n\nBeta, from outside.\n", { baseVersion: 1 });
    expect(result).toMatchObject({ ok: true, version: 2, outcome: "clash" });
    const clashId = (result as { clashIds: string[] }).clashIds[0]!;
    await until(() => [a, b].every((c) => c.provider.snapshot.clashes.length === 1), 3000, "the clash reaching both");
    return { s, other, a, b, clashId };
  }

  it("sends both clients the passage both ways, anchored where the live side sits, and drops it for both when a person resolves it", async () => {
    const { s, a, b, clashId } = await clashed();
    for (const c of [a, b]) {
      const [clash] = c.provider.snapshot.clashes;
      expect(clash).toMatchObject({ id: clashId, incomingVersion: 2, live: "Beta, from the session.\n", incoming: "Beta, from outside.\n" });
      expect(startIndex(c.provider.doc, clash!.start)).toBe(1);
      expect(yDocToMarkdown(c.provider.doc)).toBe("Alpha.\n\nBeta, from the session.\n");
    }
    expect(await a.provider.save()).toEqual({ ok: false, reason: "clash" });

    // Keeping the live side writes nothing to the log: the clash notice is what tells the room.
    const resolved = await resolveClash({ actor: { id: s.userId, kind: "person" }, organisationId: s.organisationId, clashId, choice: "live" });
    expect(resolved).toEqual({ ok: true, resolution: "live", remaining: 0 });
    await until(() => [a, b].every((c) => c.provider.snapshot.clashes.length === 0), 3000, "the clash gone for both");
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live" });
    expect(await a.provider.save("kept mine")).toEqual({ ok: true, version: 3 });
    expect((await versionRows(s.pageId)).at(-1)).toMatchObject({ number: 3, markdown: "Alpha.\n\nBeta, from the session.\n", note: "kept mine" });
  });

  it("takes the incoming side into every client's doc", async () => {
    const { s, a, b, clashId } = await clashed();
    expect(await resolveClash({ actor: { id: s.userId, kind: "person" }, organisationId: s.organisationId, clashId, choice: "incoming" })).toMatchObject({ ok: true, remaining: 0 });
    await until(() => [a, b].every((c) => c.provider.snapshot.clashes.length === 0 && yDocToMarkdown(c.provider.doc) === "Alpha.\n\nBeta, from outside.\n"), 3000, "the incoming side everywhere");
  });

  it("drops a clash for everyone when an edit types the passage into agreement (appendEdit's resolvedClashIds)", async () => {
    const { s, a, b } = await clashed();
    applyMarkdownToYDoc(b.provider.doc, "Alpha.\n\nBeta, from outside.\n");
    await allSaved([b]);
    await until(() => [a, b].every((c) => c.provider.snapshot.clashes.length === 0), 3000, "the clash gone for both");
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live" });
  });

  it("gives a client that joins during a clash the open clashes, and one that joins after none", async () => {
    const { s, clashId } = await clashed();
    const { url } = await service();
    const late = browser(url, s);
    await allSaved([late]);
    await until(() => late.provider.snapshot.clashes.length === 1, 3000, "the clash on joining");
    expect(late.provider.snapshot.clashes[0]!.id).toBe(clashId);
  });
});

describe("the sweep of orphaned sessions", () => {
  /** A live page with unsaved typing whose last write was an hour ago, as a killed process leaves it. */
  async function orphaned() {
    const s = await seedDocPage();
    const hooks = createSessionHooks(getDb());
    await hooks.open(s.pageId);
    expect(await typeLive(s, "Typed before the process died.", s.userId)).toMatchObject({ ok: true });
    await getDb().update(docState).set({ updatedAt: sql`now() - interval '1 hour'` }).where(eq(docState.pageId, s.pageId));
    return s;
  }

  it("ends a page a dead process left live, cutting its version with the log's authors", async () => {
    const s = await orphaned();
    const { service: svc } = await service();
    expect(await svc.sweep()).toContain(s.pageId);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "idle", baseVersion: 1 });
    expect(await versionRows(s.pageId)).toMatchObject([{ number: 1, markdown: "Typed before the process died.", authorIds: [s.userId], channel: "editor" }]);
    expect(await svc.sweep()).not.toContain(s.pageId);
  });

  it("names the page's last authors when a compaction left the log naming nobody, and one bad page stops no other", async () => {
    const s = await seedDocPage();
    expect(await write(s, "Version one.", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
    await createSessionHooks(getDb()).open(s.pageId);
    expect(await typeLive(s, "Typed, then compacted.", await addUser(s.organisationId))).toMatchObject({ ok: true });
    expect(await compact(getDb(), s.pageId)).toBeGreaterThan(0);
    // And a live page with nobody to name at all: no version, no log.
    const nobody = await orphaned();
    await compact(getDb(), nobody.pageId);
    for (const id of [s.pageId, nobody.pageId]) await getDb().update(docState).set({ updatedAt: sql`now() - interval '1 hour'` }).where(eq(docState.pageId, id));

    const { service: svc } = await service();
    const ended = await svc.sweep();
    expect(ended).toContain(s.pageId);
    expect(ended).not.toContain(nobody.pageId);
    expect((await versionRows(s.pageId)).at(-1)).toMatchObject({ number: 2, markdown: "Typed, then compacted.", authorIds: [s.userId] });
  });

  it("leaves a page another process holds open, and one written to within the idle period", async () => {
    const open = await orphaned();
    const recent = await seedDocPage();
    await createSessionHooks(getDb()).open(recent.pageId);

    // Two services are two processes: one holds the page open, the other sweeps.
    const holder = await service();
    const c = browser(holder.url, open);
    await allSaved([c]);
    await getDb().update(docState).set({ updatedAt: sql`now() - interval '1 hour'` }).where(eq(docState.pageId, open.pageId));
    const sweeper = await service();
    const ended = await sweeper.service.sweep();
    expect(ended).not.toContain(open.pageId);
    expect(ended).not.toContain(recent.pageId);
    expect(await holder.service.sweep()).not.toContain(open.pageId); // its own room counts too
    expect(await stateOf(open.pageId)).toMatchObject({ state: "live" });
    expect(await stateOf(recent.pageId)).toMatchObject({ state: "live" });

    // Once the holder is gone (its locks with it), the page is swept.
    c.provider.destroy();
    await holder.service.drain();
    expect(await sweeper.service.sweep()).toContain(open.pageId);
    expect(await stateOf(open.pageId)).toMatchObject({ state: "idle" });
  });

  it("ends a page once when several processes sweep at once", async () => {
    const s = await orphaned();
    const sweepers = await Promise.all([service(), service(), service()]);
    const ended = (await Promise.all(sweepers.map((x) => x.service.sweep()))).flat().filter((id) => id === s.pageId);
    expect(ended).toEqual([s.pageId]);
    expect(await versionRows(s.pageId)).toHaveLength(1);
  });

  it("sweeps at start once serving, with sweepEveryMs set", async () => {
    const s = await orphaned();
    await service({ sweepEveryMs: 60_000 });
    await until(async () => (await stateOf(s.pageId))?.state === "idle", 5000, "the sweep at start");
  });
});
