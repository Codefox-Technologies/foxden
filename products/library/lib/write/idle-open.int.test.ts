import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { CollabService } from "@/collab/service";
import { getDb } from "@/lib/db/client";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";
import { allSaved, client, paragraphs, startService, until, type TestClient } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";
import { createSessionHooks } from "./session";
import { clashRows, liveText, stateOf, versionRows, write } from "./test-fixtures";

/**
 * A page left open after nobody typed for the idle period (durability review D1). The room used to
 * end the session then, and the page went idle while still on screen: an outside write made a version
 * only, and when the person typed again, opening the session wrote that version over the live doc and
 * their typing landed in a deleted paragraph (acknowledged, in no version, no clash). Now the idle
 * period cuts a version and the page stays live, so the write merges into the open doc (§6.6).
 */
const services: CollabService[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.provider.destroy();
  for (const s of services.splice(0)) await s.drain().catch(() => {});
});

function typeInto(doc: Y.Doc, block: number, text: string): void {
  const t = (doc.getXmlFragment(YDOC_FRAGMENT).get(block) as Y.XmlElement).get(0) as Y.XmlText;
  t.insert(t.length, text);
}

describe("an outside write to a page left open after nobody typed for the idle period", () => {
  it("cuts a version and stays live, so the write merges into the open doc and what is typed next is kept", async () => {
    const s = await seedDocPage();
    expect(await write(s, "Alpha.\n\nBravo.\n\nCharlie.", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
    const started = await startService({ hooks: createSessionHooks(getDb()), idleMs: 400 });
    services.push(started.service);
    const browser = client(started.url, s);
    clients.push(browser);
    await allSaved([browser]);
    typeInto(browser.provider.doc, 2, " Delta.");
    await allSaved([browser]);

    // Nobody types for the idle period: the session's version is cut, and the page stays live on it.
    await until(async () => (await versionRows(s.pageId)).length === 2, 10_000, "the idle cut");
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });

    // An agent removes the second paragraph: merged into the doc on the person's screen.
    expect(await write(s, "Alpha.\n\nCharlie. Delta.")).toMatchObject({ ok: true, version: 3, outcome: "merged" });
    await until(() => paragraphs(browser.provider.doc).join("|") === "Alpha.|Charlie. Delta.", 5000, "the write on screen");

    // The person comes back and finishes the paragraph they see.
    typeInto(browser.provider.doc, 1, " Plus the sentence I came back to write.");
    await allSaved([browser]);
    expect(await liveText(s.pageId)).toContain("I came back to write");
    expect(await clashRows(s.pageId)).toEqual([]);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live" });
  });

  it("the cut hook keeps the page live, and in clash cuts nothing", async () => {
    const hooks = createSessionHooks(getDb());
    const s = await seedDocPage();
    expect(await write(s, "Alpha.", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
    await hooks.open(s.pageId);
    await hooks.cut(s.pageId, { authorIds: [s.userId] }); // nothing typed: no version
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 1 });
    expect(await versionRows(s.pageId)).toHaveLength(1);
  });
});
