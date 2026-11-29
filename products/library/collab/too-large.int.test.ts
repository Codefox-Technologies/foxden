import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";
import { client, paragraphs, sleep, startService, storedDoc, type, until, type TestClient } from "@/lib/test/collab";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { maxLiveLogBytes } from "@/lib/write/doc";
import { createSessionHooks } from "@/lib/write/session";
import { getDb } from "@/lib/db/client";
import { messageLimits, type CollabService } from "./service";

// An edit too large to save (§15.4). It used to throw in the write path, close its socket "not
// saved", and the provider reconnected and replayed it, to be refused again, for as long as the tab
// stayed open. Now it is a typed refusal: final for that edit, the socket kept, nothing sent until
// the person changes something, nothing acknowledged lost, and nobody else touched.
//
// The doc cap is the operator's setting (LIBRARY_MAX_DOC_MB); this file sets 0.01 MB, so the live log
// holds about 84 KB and one message about 42 KB, and the pages it pastes stay small.
const saved = vi.hoisted(() => {
  const before = process.env.LIBRARY_MAX_DOC_MB;
  process.env.LIBRARY_MAX_DOC_MB = "0.01"; // before anything parses the environment
  return before;
});
afterAll(() => {
  if (saved === undefined) delete process.env.LIBRARY_MAX_DOC_MB;
  else process.env.LIBRARY_MAX_DOC_MB = saved;
});

const services: CollabService[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.provider.destroy();
  for (const s of services.splice(0)) await s.drain().catch(() => {});
});

const ME = Symbol("the person typing"); // what the editor's undo tracks
/** A paste of one paragraph: `marker` and `n` characters after it, as the person's own edit. */
function paste(c: TestClient, marker: string, n: number): void {
  c.provider.doc.transact(() => type(c.provider.doc, marker + " " + "p".repeat(n)), ME);
}
const texts = (doc: Y.Doc) => paragraphs(doc).map((p) => p.split(" ")[0]);

/** Ada and Ben edit a page that already holds most of what its log may (60 KB of an 84 KB limit). */
async function setUp() {
  const org = await seedOrg();
  const ada = await seedPerson(org, { name: "Ada Lovelace" });
  const ben = await seedPerson(org, { name: "Ben Bright" });
  const space = await seedSpace(org, { visibility: "private", members: [[ada.id, "manage"], [ben.id, "edit"]] });
  const page = await seedPage(org, space.id, { authorId: ada.id, markdown: `FILLER ${"f".repeat(60_000)}\n` });
  const { service, url } = await startService({ hooks: createSessionHooks(getDb()) });
  services.push(service);
  const a = client(url, { userId: ada.id, organisationId: org.id, pageId: page.id });
  const b = client(url, { userId: ben.id, organisationId: org.id, pageId: page.id });
  clients.push(a, b);
  await until(() => a.provider.snapshot.status === "saved" && b.provider.snapshot.status === "saved", 10_000, "both connected");
  const undo = new Y.UndoManager(a.provider.doc.getXmlFragment(YDOC_FRAGMENT), { trackedOrigins: new Set([ME]) });
  type(a.provider.doc, "ACKED");
  await until(() => a.provider.snapshot.status === "saved" && texts(b.provider.doc).includes("ACKED"), 10_000, "Ada's first edit saved");
  return { page, a, b, undo };
}

describe("an edit too large to save", () => {
  it("is refused once and kept, with the socket open, until the person undoes it; nothing acknowledged is lost, and Ben carries on", async () => {
    const { page, a, b, undo } = await setUp();
    const [socket] = [...a.net.open];
    const [benSocket] = [...b.net.open];

    paste(a, "HUGE", 30_000); // under one message, over what the log may still take
    await until(() => a.provider.snapshot.status === "too-large", 5000, "Ada told it is too large");
    expect(a.provider.snapshot.unsaved).toBe(true);
    const sent = a.net.ledger.sent.length;

    // Final for that edit: no reconnect and no resend while nothing changes.
    await sleep(2500);
    expect([...a.net.open]).toEqual([socket]);
    expect(socket!.readyState).toBe(WebSocket.OPEN);
    expect(a.net.ledger.sent.length).toBe(sent);
    expect(a.provider.snapshot.status).toBe("too-large");

    // Ben is untouched: same socket, never sees the paste, and his edits save and reach Ada.
    expect([...b.net.open]).toEqual([benSocket]);
    expect(texts(b.provider.doc)).not.toContain("HUGE");
    type(b.provider.doc, "BEN-DURING");
    await until(() => b.provider.snapshot.status === "saved" && texts(a.provider.doc).includes("BEN-DURING"), 10_000, "Ben's edit saved and seen by Ada");
    expect(texts(await storedDoc(page.id))).toEqual(["FILLER", "ACKED", "BEN-DURING"]);

    // Ada undoes it: the resend is the size of a deletion, and is taken.
    undo.undo();
    await until(() => a.provider.snapshot.status === "saved", 10_000, "Ada saved after the undo");
    expect([...a.net.open]).toEqual([socket]);
    type(a.provider.doc, "ADA-AFTER");
    await until(() => a.provider.snapshot.status === "saved" && texts(b.provider.doc).includes("ADA-AFTER"), 10_000, "Ada typing again");
    const stored = await storedDoc(page.id);
    expect(texts(stored)).toEqual(["FILLER", "ACKED", "BEN-DURING", "ADA-AFTER"]);
    expect(texts(a.provider.doc)).toEqual(texts(stored));
    expect(texts(b.provider.doc)).toEqual(texts(stored));
  });

  it("is taken once the person splits the page: what they cut makes the room", async () => {
    const { page, a, b } = await setUp();
    paste(a, "HUGE", 30_000);
    await until(() => a.provider.snapshot.status === "too-large", 5000, "Ada told it is too large");

    // Ada moves the filler elsewhere instead of undoing: she cuts it from this page.
    a.provider.doc.getXmlFragment(YDOC_FRAGMENT).delete(0, 1);
    await until(() => a.provider.snapshot.status === "saved", 10_000, "Ada saved after cutting the page down");
    await until(() => texts(b.provider.doc).includes("HUGE"), 10_000, "Ben sees the paste");
    const stored = await storedDoc(page.id);
    expect(texts(stored)).toEqual(["ACKED", "HUGE"]);
    expect(texts(b.provider.doc)).toEqual(texts(stored));
  });

  it("is final too when one message is more than the service reads, and nothing reconnects in a loop", async () => {
    const { page, a, b, undo } = await setUp();
    const over = messageLimits().maxMessageBytes + 1000;
    expect(over).toBeLessThan(maxLiveLogBytes());

    paste(a, "HUGE", over);
    await until(() => a.provider.snapshot.status === "too-large", 5000, "Ada told it is too large");
    // The service closed that socket unread (1009); the provider comes back to keep seeing the page, and sends nothing.
    await until(() => a.net.open.size === 1 && [...a.net.open][0]!.readyState === WebSocket.OPEN, 10_000, "Ada reconnected");
    const [socket] = [...a.net.open];
    const sent = a.net.ledger.sent.length;
    await sleep(2500);
    expect([...a.net.open]).toEqual([socket]);
    expect(a.net.ledger.sent.length).toBe(sent);
    expect(a.provider.snapshot.status).toBe("too-large");
    type(b.provider.doc, "BEN-DURING");
    await until(() => texts(a.provider.doc).includes("BEN-DURING"), 10_000, "Ada still sees Ben");

    undo.undo();
    await until(() => a.provider.snapshot.status === "saved", 10_000, "Ada saved after the undo");
    expect(texts(await storedDoc(page.id))).toEqual(["FILLER", "ACKED", "BEN-DURING"]);
  });
});
