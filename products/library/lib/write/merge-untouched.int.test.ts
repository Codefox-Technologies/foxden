import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { getDb } from "@/lib/db/client";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";
import { loadDoc } from "@/lib/doc/log";
import { seedDocPage } from "@/lib/test/factories";
import { createSessionHooks } from "./session";
import { editLive, rebuild, write } from "./test-fixtures";

/**
 * Durability review D5, §6.5 point 4, "a clean result is... applied to the live doc as the smallest set
 * of block changes, so unchanged blocks ... are left alone". The merge reads the live doc through
 * markdown, and the codec drops what markdown cannot hold (a trailing or leading space, a trailing hard
 * break), so the merged doc applied back rewrites every such block, including the one someone is typing
 * in, although the write never touched it. Their next word then runs into the last.
 */
const hooks = createSessionHooks();
const blockTexts = (doc: Y.Doc) =>
  doc
    .getXmlFragment(YDOC_FRAGMENT)
    .toArray()
    .map((el) => (el as Y.XmlElement).toArray().map((c) => (c instanceof Y.XmlText ? c.toString() : `<${(c as Y.XmlElement).nodeName}>`)).join(""));

describe("a clean merge into a live doc", () => {
  it("leaves a block the write did not touch exactly as the person typing in it left it", async () => {
    const s = await seedDocPage();
    expect(await write(s, "First.\n\nMiddle.\n\nLast.", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
    await hooks.open(s.pageId);
    // Someone is typing at the end of the last paragraph: "Last. typing " (the next word comes next).
    const typed = await editLive(s, s.userId, (f) => {
      const text = (f.get(f.length - 1) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(text.length, " typing ");
    });
    expect(typed).toMatchObject({ ok: true });
    expect(blockTexts(rebuild(await loadDoc(getDb(), s.pageId)))).toEqual(["First.", "Middle.", "Last. typing "]);

    // An agent's write that changes only the first paragraph, against version 1: a clean merge.
    expect(await write(s, "First, edited.\n\nMiddle.\n\nLast.")).toMatchObject({ ok: true, version: 2, outcome: "merged" });

    // Before the fix the last paragraph came back as "Last. typing": the space under the person's cursor was gone.
    expect(blockTexts(rebuild(await loadDoc(getDb(), s.pageId)))).toEqual(["First, edited.", "Middle.", "Last. typing "]);
  });
});
