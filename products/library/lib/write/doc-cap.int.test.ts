import { afterAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { getDb } from "@/lib/db/client";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";
import { appendUpdates, withPageLock } from "@/lib/doc/log";
import { seedDocPage } from "@/lib/test/factories";
import { maxDocBytes, maxLiveLogBytes, readLiveDoc, updatesFrom } from "./doc";
import { createSessionHooks } from "./session";
import { editLive, latest, liveText, write } from "./test-fixtures";

/**
 * §15.4's doc cap, on both ways into a doc (security review S2: neither checked a size,
 * and everything after them, the merge, the diff and the version, scales with it). The cap is an
 * operator setting (`LIBRARY_MAX_DOC_MB`); this file sets it to 0.01 MB, so a doc's live log holds
 * about 84 KB.
 */
const saved = vi.hoisted(() => {
  const before = process.env.LIBRARY_MAX_DOC_MB;
  process.env.LIBRARY_MAX_DOC_MB = "0.01"; // before anything parses the environment
  return before;
});
afterAll(() => {
  if (saved === undefined) delete process.env.LIBRARY_MAX_DOC_MB;
  else process.env.LIBRARY_MAX_DOC_MB = saved;
});

const hooks = createSessionHooks();
const paragraph = (text: string) => (fragment: Y.XmlFragment) => {
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  fragment.push([p]);
};

describe("the doc cap", () => {
  it("is the operator's setting", () => {
    expect(maxDocBytes()).toBe(Math.floor(0.01 * 1024 * 1024));
    expect(maxLiveLogBytes()).toBe(8 * maxDocBytes());
  });

  it("refuses an outside write over the cap of markdown, and saves nothing", async () => {
    const s = await seedDocPage();
    const over = "x".repeat(maxDocBytes() + 1);
    expect(await write(s, over, { baseVersion: null })).toMatchObject({ ok: false, reason: "too-large", message: expect.stringContaining("0.01 MB") });
    expect(await latest(s.pageId)).toBeNull();
    expect(await write(s, "Small.", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
  });

  it("refuses a live edit that would take the doc's log past its limit as too large, and appends nothing", async () => {
    const s = await seedDocPage();
    expect(await write(s, "Notes.", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
    await hooks.open(s.pageId);
    expect(await editLive(s, s.userId, paragraph("y".repeat(maxLiveLogBytes())))).toEqual({ ok: false, reason: "too-large" });
    expect(await liveText(s.pageId)).toBe("Notes.");
    // An edit of ordinary size still lands.
    const typed = await editLive(s, s.userId, (f) => ((f.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, "More. "));
    expect(typed).toMatchObject({ ok: true });
    expect(await liveText(s.pageId)).toBe("More. Notes.");
  });

  it("takes an edit that only deletes, however full the doc's log is, so a page at the limit can be cut down", async () => {
    const s = await seedDocPage();
    expect(await write(s, "Keep.", { baseVersion: null })).toMatchObject({ ok: true });
    await hooks.open(s.pageId);
    // A log already past the limit (a doc from before the cap, or one the setting was lowered under).
    await withPageLock(getDb(), s.pageId, async (tx) => {
      const doc = await readLiveDoc(tx, s.pageId);
      await appendUpdates(tx, { ...s, authorId: s.userId, updates: updatesFrom(doc, () => paragraph("z".repeat(maxLiveLogBytes()))(doc.getXmlFragment(YDOC_FRAGMENT))) });
    });
    expect(await editLive(s, s.userId, paragraph("Another line."))).toEqual({ ok: false, reason: "too-large" });
    expect(await editLive(s, s.userId, (f) => f.delete(1, 1))).toMatchObject({ ok: true });
    expect(await liveText(s.pageId)).toBe("Keep.");
  });
});
