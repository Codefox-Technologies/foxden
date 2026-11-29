import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CollabNoAccess, CollabProvider } from "@/lib/collab/client";
import { collabTokenFor } from "@/lib/collab/page-token";
import { encodeUpdate } from "@/lib/collab/protocol";
import { getDb } from "@/lib/db/client";
import { spaceMembers } from "@/lib/db/schema";
import { client, paragraphs, sleep, startService, storedDoc, type, until, type TestClient } from "@/lib/test/collab";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { createSessionHooks } from "@/lib/write/session";
import type { Viewer } from "@/lib/spaces/access";
import type { CollabService } from "./service";

// A refusal is final for the page. It used to be retried like a dropped connection: a person whose
// access was taken away had their provider ask for a token (refused) and a socket every few seconds,
// for as long as the tab stayed open, and a refused message was sent again on every reconnection.
const db = () => getDb();
const services: CollabService[] = [];
const providers: CollabProvider[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const p of providers.splice(0)) p.destroy();
  for (const c of clients.splice(0)) c.provider.destroy();
  for (const s of services.splice(0)) await s.drain().catch(() => {});
});

/** A browser as the page view runs one: every token from the app's decision, refused as `CollabNoAccess`. */
function browser(url: string, viewer: Viewer, pageId: string) {
  const asked = { tokens: 0, sockets: 0 };
  class Counted extends WebSocket {
    constructor(u: string | URL, p?: string | string[]) {
      super(u, p);
      asked.sockets++;
    }
  }
  const provider = new CollabProvider({
    pageId,
    url,
    store: null,
    WebSocket: Counted as unknown as typeof WebSocket,
    token: async () => {
      asked.tokens++;
      const t = await collabTokenFor(db(), viewer, pageId, process.env.APP_SECRET!);
      if (!t) throw new CollabNoAccess("not_found");
      return t;
    },
  });
  providers.push(provider);
  return { provider, asked };
}

describe("a refusal", () => {
  it("of a person whose access was taken away mid-session is final: nothing reconnects until their access returns and they come back", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org);
    const ben = await seedPerson(org);
    const space = await seedSpace(org, { visibility: "private", members: [[ada.id, "manage"], [ben.id, "edit"]] });
    const page = await seedPage(org, space.id, { authorId: ada.id, markdown: "Start.\n" });
    const { service, url } = await startService({ hooks: createSessionHooks(db()) });
    services.push(service);
    const a = browser(url, ada, page.id);
    const b = browser(url, ben, page.id);
    await until(() => a.provider.snapshot.status === "saved" && b.provider.snapshot.status === "saved", 10_000, "both in");

    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.userId, ben.id)));
    await until(() => b.provider.snapshot.status === "no-access", 10_000, "Ben told he has no access");
    const asked = { ...b.asked };
    await sleep(4000); // the old backoff asked again at about 0.25, 0.5, 1 and 2 seconds
    expect(b.asked).toEqual(asked);
    expect(b.provider.snapshot.status).toBe("no-access");

    // Ada carries on.
    type(a.provider.doc, "ADA-AFTER");
    await until(() => a.provider.snapshot.status === "saved" && paragraphs(a.provider.doc).includes("ADA-AFTER"), 10_000, "Ada saved");

    // Coming back to the tab while still without access asks once, and stays.
    await b.provider.resume();
    expect(b.asked).toEqual({ ...asked, tokens: asked.tokens + 1 });
    expect(b.provider.snapshot.status).toBe("no-access");

    // Access returns: the next time he is back, he is in again, with what he missed.
    await db().insert(spaceMembers).values({ organisationId: org.id, spaceId: space.id, userId: ben.id, spaceRight: "edit" });
    await b.provider.resume();
    await until(() => b.provider.snapshot.status === "saved" && paragraphs(b.provider.doc).includes("ADA-AFTER"), 10_000, "Ben back in");
    type(b.provider.doc, "BEN-BACK");
    await until(() => paragraphs(a.provider.doc).includes("BEN-BACK") && b.provider.snapshot.status === "saved", 10_000, "Ben's edit saved");
    expect(paragraphs(await storedDoc(page.id))).toEqual(expect.arrayContaining(["ADA-AFTER", "BEN-BACK"]));
  });

  it("of a message is final too, and only a reload starts again", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org);
    const space = await seedSpace(org, { visibility: "private", members: [[ada.id, "manage"]] });
    const page = await seedPage(org, space.id, { authorId: ada.id, markdown: "Start.\n" });
    const { service, url } = await startService({ hooks: createSessionHooks(db()) });
    services.push(service);
    const c = client(url, { userId: ada.id, organisationId: org.id, pageId: page.id });
    clients.push(c);
    await until(() => c.provider.snapshot.status === "saved", 10_000, "in");

    // Content outside the editor's fragment, as a broken client might send it: refused, 4403.
    const doc = new Y.Doc();
    doc.getText("notes").insert(0, "not for here");
    const [socket] = [...c.net.open];
    socket!.send(encodeUpdate(99, Y.encodeStateAsUpdate(doc)));
    await until(() => c.provider.snapshot.status === "refused", 5000, "the tab told it was refused");
    const sent = c.net.ledger.sent.length;
    await sleep(3000);
    expect(c.net.open.size).toBe(0);
    expect(c.net.ledger.sent.length).toBe(sent);
    await c.provider.resume(); // only `no-access` resumes
    expect(c.provider.snapshot.status).toBe("refused");
    expect(c.net.open.size).toBe(0);
  });
});
