import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { getDb, pgClient } from "@/lib/db/client";
import { docState, docUpdates } from "@/lib/db/schema";
import { seedDocPage } from "@/lib/test/factories";
import { applyMarkdownToYDoc, yDocToMarkdown, YDOC_FRAGMENT } from "./codec";
import { appendUpdates, compact, DOC_CHANNEL, loadDoc, parseDocNotice, readUpdatesAfter, withPageLock, type LoadedDoc } from "./log";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !check(); await sleep(20)) if (Date.now() > end) throw new Error("timed out");
}

/** A replica rebuilt from what the log holds, as the collab service rebuilds a doc on open. */
function rebuild(loaded: LoadedDoc): Y.Doc {
  const doc = new Y.Doc();
  if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
  for (const { update } of loaded.updates) Y.applyUpdate(doc, update);
  return doc;
}

/** A browser's session: each markdown text it types becomes the Yjs updates it would send. */
function session(texts: string[]): { doc: Y.Doc; updates: Uint8Array[] } {
  const doc = new Y.Doc();
  const updates: Uint8Array[] = [];
  doc.on("update", (u: Uint8Array) => updates.push(u));
  for (const md of texts) applyMarkdownToYDoc(doc, md);
  return { doc, updates };
}

describe("the doc log", () => {
  it("never duplicates or skips a seq, whatever appends from however many connections", async () => {
    const s = await seedDocPage();
    const workers = 8;
    const rounds = 6;
    const taken: number[][] = [];
    // The page has no doc_state row yet, so the first appends also race to create it.
    await Promise.all(
      Array.from({ length: workers }, async (_, w) => {
        for (let r = 0; r < rounds; r++) {
          const batch = Array.from({ length: 1 + ((w + r) % 3) }, (_, i) => new Uint8Array([w, r, i]));
          taken.push(await getDb().transaction((tx) => appendUpdates(tx, { ...s, updates: batch, authorId: s.userId })));
        }
      }),
    );

    const all = taken.flat().sort((a, b) => a - b);
    expect(all).toEqual(Array.from({ length: all.length }, (_, i) => i + 1));
    for (const seqs of taken) expect(seqs).toEqual(seqs.map((_, i) => seqs[0]! + i)); // each batch is a run
    const stored = await getDb().select({ seq: docUpdates.seq }).from(docUpdates).where(eq(docUpdates.pageId, s.pageId));
    expect(stored.map((r) => r.seq).sort((a, b) => a - b)).toEqual(all);
    expect((await loadDoc(getDb(), s.pageId)).lastSeq).toBe(all.length);
  });

  it("announces an append only when its transaction commits, and never a rolled back one", async () => {
    const s = await seedDocPage();
    const heard: string[] = [];
    const { unlisten } = await pgClient().listen(DOC_CHANNEL, (payload) => {
      if (parseDocNotice(payload)?.pageId === s.pageId) heard.push(payload);
    });
    try {
      await getDb()
        .transaction(async (tx) => {
          await appendUpdates(tx, { ...s, updates: [new Uint8Array([1])], authorId: s.userId });
          tx.rollback();
        })
        .catch(() => undefined);

      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let seqs: number[] = [];
      const committing = getDb().transaction(async (tx) => {
        seqs = await appendUpdates(tx, { ...s, updates: [new Uint8Array([2]), new Uint8Array([3])], authorId: s.userId });
        await held;
      });
      await until(() => seqs.length > 0);
      await sleep(250);
      expect(heard).toEqual([]); // appended, not yet committed: nothing said

      release();
      await committing;
      await until(() => heard.length > 0);
      // The rolled back append burned no seq and was never announced.
      expect(seqs).toEqual([1, 2]);
      expect(heard).toEqual([`${s.pageId}:2`]);
      expect(parseDocNotice(heard[0]!)).toEqual({ pageId: s.pageId, lastSeq: 2 });
    } finally {
      await unlisten();
    }
  });

  it("serialises writers: an append waits while another transaction holds the page", async () => {
    const s = await seedDocPage();
    // The row exists first, so what holds the second writer is the row lock, not the first insert.
    await getDb().transaction((tx) => appendUpdates(tx, { ...s, updates: [new Uint8Array([0])], authorId: s.userId }));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked = false;
    const holder = withPageLock(getDb(), s.pageId, async () => {
      locked = true;
      await held;
    });
    await until(() => locked);

    let appended = false;
    const appending = getDb()
      .transaction((tx) => appendUpdates(tx, { ...s, updates: [new Uint8Array([1])], authorId: s.userId }))
      .then(() => (appended = true));
    await sleep(250);
    expect(appended).toBe(false);

    release();
    await Promise.all([holder, appending]);
    expect(appended).toBe(true);
  });

  it("loads the same doc after compaction as before it, and keeps appending after it", async () => {
    const s = await seedDocPage();
    const texts = ["# Proposal", "# Proposal\n\nPrice: 10.", "# Proposal\n\nPrice: 12.\n\nTerms follow."];
    const { doc, updates } = session(texts);
    await getDb().transaction((tx) => appendUpdates(tx, { ...s, updates: updates.slice(0, 1), authorId: s.userId }));
    await getDb().transaction((tx) => appendUpdates(tx, { ...s, updates: updates.slice(1), authorId: s.userId }));

    const before = await loadDoc(getDb(), s.pageId);
    expect(before.snapshot).toBeNull();
    expect(yDocToMarkdown(rebuild(before))).toBe(texts[2]);

    expect(await compact(getDb(), s.pageId)).toBe(updates.length);
    const after = await loadDoc(getDb(), s.pageId);
    expect(after).toMatchObject({ updates: [], snapshotSeq: before.lastSeq, lastSeq: before.lastSeq, state: "idle", baseVersion: null });
    const rebuilt = rebuild(after);
    expect(yDocToMarkdown(rebuilt)).toBe(texts[2]);
    expect(rebuilt.getXmlFragment(YDOC_FRAGMENT).toString()).toBe(rebuild(before).getXmlFragment(YDOC_FRAGMENT).toString());
    expect(Y.encodeStateVector(rebuilt)).toEqual(Y.encodeStateVector(doc));

    // The session carries on: new edits land after the snapshot, numbered on from it.
    const more: Uint8Array[] = [];
    doc.on("update", (u: Uint8Array) => more.push(u));
    applyMarkdownToYDoc(doc, `${texts[2]}\n\nSigned.`);
    const seqs = await getDb().transaction((tx) => appendUpdates(tx, { ...s, updates: more, authorId: s.userId }));
    expect(seqs[0]).toBe(before.lastSeq + 1);
    expect(yDocToMarkdown(rebuild(await loadDoc(getDb(), s.pageId)))).toBe(`${texts[2]}\n\nSigned.`);
  });

  it("compacts with garbage collection: deleted text is gone from the stored bytes", async () => {
    const s = await seedDocPage();
    const { updates } = session(["Key: SECRET-VALUE-123", "Key: removed"]);
    await getDb().transaction((tx) => appendUpdates(tx, { ...s, updates, authorId: s.userId }));
    const raw = Buffer.concat((await loadDoc(getDb(), s.pageId)).updates.map((u) => u.update));
    expect(raw.includes("SECRET-VALUE-123")).toBe(true);

    await compact(getDb(), s.pageId);
    const [row] = await getDb().select({ snapshot: docState.snapshot }).from(docState).where(eq(docState.pageId, s.pageId));
    expect(Buffer.from(row!.snapshot!).includes("SECRET-VALUE-123")).toBe(false);
    expect(yDocToMarkdown(rebuild(await loadDoc(getDb(), s.pageId)))).toBe("Key: removed");
  });

  it("lets only one of two racing compactions write", async () => {
    const s = await seedDocPage();
    const { updates } = session(["One.", "One.\n\nTwo.", "One.\n\nTwo.\n\nThree."]);
    await getDb().transaction((tx) => appendUpdates(tx, { ...s, updates, authorId: s.userId }));
    const folded = await Promise.all([compact(getDb(), s.pageId), compact(getDb(), s.pageId)]);
    expect(folded.sort((a, b) => a - b)).toEqual([0, updates.length]);
    expect(yDocToMarkdown(rebuild(await loadDoc(getDb(), s.pageId)))).toBe("One.\n\nTwo.\n\nThree.");
  });

  it("reads the tail after a seq, and says so when compaction has passed it", async () => {
    const s = await seedDocPage();
    const { updates } = session(["a", "ab", "abc", "abcd"]);
    await getDb().transaction((tx) => appendUpdates(tx, { ...s, updates: updates.slice(0, 2), authorId: s.userId }));
    expect(await readUpdatesAfter(getDb(), s.pageId, 2)).toEqual([]);
    await getDb().transaction((tx) => appendUpdates(tx, { ...s, updates: updates.slice(2), authorId: s.userId }));
    expect((await readUpdatesAfter(getDb(), s.pageId, 2))!.map((u) => u.seq)).toEqual([3, 4]);

    await compact(getDb(), s.pageId);
    expect(await readUpdatesAfter(getDb(), s.pageId, 2)).toBeNull();
    expect(await readUpdatesAfter(getDb(), s.pageId, 4)).toEqual([]);
  });

  it("refuses a page outside the organisation it is told, and a page that does not exist", async () => {
    const a = await seedDocPage();
    const b = await seedDocPage();
    await expect(
      getDb().transaction((tx) => appendUpdates(tx, { ...a, organisationId: b.organisationId, updates: [new Uint8Array([1])], authorId: a.userId })),
    ).rejects.toThrow(/not in/);
    await expect(withPageLock(getDb(), "pge_missing", async () => undefined)).rejects.toThrow(/no page/);
  });
});
