import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { CollabProvider } from "@/lib/collab/client";
import { collabTokenFor } from "@/lib/collab/page-token";
import { CLOSE } from "@/lib/collab/protocol";
import { getDb } from "@/lib/db/client";
import { spaceMembers, spaces, users } from "@/lib/db/schema";
import { trashPage } from "@/lib/pages/write";
import { client, paragraphs, sleep, startService, storedDoc, type, until, type TestClient } from "@/lib/test/collab";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import type { Viewer } from "@/lib/spaces/access";
import { moveToSpace } from "@/lib/write/move";
import { archiveSpace, unarchiveSpace } from "@/lib/spaces/lifecycle";
import { createSessionHooks } from "@/lib/write/session";
import { stateOf, versionRows } from "@/lib/write/test-fixtures";
import type { CollabService } from "./service";

// An open collab socket after access is taken away (security review S3). The collab service decides
// access again as each connection joins, and for every open connection whenever 0014's triggers
// announce a change in the organisation: one that lost the page is closed, one that lost its edit
// right is closed and comes back read only.
const db = () => getDb();
const services: CollabService[] = [];
const clients: TestClient[] = [];
const providers: CollabProvider[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.provider.destroy();
  for (const p of providers.splice(0)) p.destroy();
  for (const s of services.splice(0)) await s.drain().catch(() => {});
});

async function serve() {
  const started = await startService({ hooks: createSessionHooks(db()) });
  services.push(started.service);
  return started;
}

/** A browser whose every token comes from the app's own decision, as the page view's do. */
function browser(url: string, viewer: Viewer, pageId: string): CollabProvider {
  const provider = new CollabProvider({
    pageId,
    url,
    store: null,
    token: async () => {
      const t = await collabTokenFor(db(), viewer, pageId, process.env.APP_SECRET!);
      if (!t) throw new Error("not_found");
      return t;
    },
  });
  providers.push(provider);
  return provider;
}

/** A raw socket on a token: how it closed, and how many messages it was sent first. */
function rawSocket(url: string, token: string): Promise<{ code: number; messages: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${url}?token=${encodeURIComponent(token)}`);
    let messages = 0;
    ws.onmessage = () => messages++;
    ws.onclose = (ev) => resolve({ code: ev.code, messages });
  });
}

describe("an open collab socket after access is taken away", () => {
  it("a person removed from a space and deactivated cannot type into its page any more", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const editor = await seedPerson(org);
    const space = await seedSpace(org, { visibility: "private", members: [[manager.id, "manage"], [editor.id, "edit"]] });
    const page = await seedPage(org, space.id, { authorId: manager.id, markdown: "Start.\n" });
    const { url } = await serve();

    const t = await collabTokenFor(db(), editor, page.id);
    expect(t).not.toBeNull();
    const c = client(url, { userId: editor.id, organisationId: org.id, pageId: page.id }, { canEdit: true });
    clients.push(c);
    await until(() => c.provider.snapshot.status === "saved");

    // The manager removes them, and an admin deactivates them.
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.userId, editor.id)));
    await db().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, editor.id));
    expect(await collabTokenFor(db(), editor, page.id)).toBeNull(); // the app would refuse a new token

    type(c.provider.doc, "WRITTEN-AFTER-REVOCATION");
    await sleep(1500);
    const stored = paragraphs(await storedDoc(page.id));
    expect(stored).not.toContain("WRITTEN-AFTER-REVOCATION");
  });

  it("a deactivated editor is closed even where the space is open to the whole organisation", async () => {
    const org = await seedOrg();
    const editor = await seedPerson(org);
    const space = await seedSpace(org, { visibility: "org", members: [[editor.id, "edit"]] });
    const page = await seedPage(org, space.id, { authorId: editor.id, markdown: "Start.\n" });
    const { url } = await serve();
    const c = client(url, { userId: editor.id, organisationId: org.id, pageId: page.id });
    clients.push(c);
    await until(() => c.provider.snapshot.status === "saved");

    await db().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, editor.id));
    await until(() => c.provider.snapshot.status !== "saved", 5000, "the deactivated editor closed");
    type(c.provider.doc, "TYPED-WHILE-DEACTIVATED");
    await sleep(1500);
    expect(paragraphs(await storedDoc(page.id))).not.toContain("TYPED-WHILE-DEACTIVATED");
  });

  it("a page moved with its history into a private space waits for its readers to leave, and a token from before the move opens nothing", async () => {
    const org = await seedOrg();
    const mover = await seedPerson(org);
    const reader = await seedPerson(org);
    const company = await seedSpace(org, { visibility: "org", members: [[mover.id, "manage"]] });
    const board = await seedSpace(org, { visibility: "private", members: [[mover.id, "manage"]] });
    const page = await seedPage(org, company.id, { authorId: mover.id, markdown: "Agenda.\n" });
    const { url, service } = await serve();
    const move = () => moveToSpace({ person: { ...mover, kind: "person" }, pageId: page.id, spaceId: board.id, withHistory: true, waitMs: 0 });

    const r = browser(url, reader, page.id);
    await until(() => r.snapshot.status === "saved");
    expect(await move()).toMatchObject({ ok: false, reason: "open" }); // on the reader's screen

    // The reader leaves holding a token minted while they could read it (tokens live two minutes).
    const stale = (await collabTokenFor(db(), reader, page.id, process.env.APP_SECRET!))!;
    r.destroy();
    await until(() => service.metrics().pages === 0, 10_000, "the room closed");
    expect(await move()).toMatchObject({ ok: true });
    expect(await collabTokenFor(db(), reader, page.id)).toBeNull();

    // A board member writes in its new home; the stale token is turned away before it is sent a byte.
    const m = browser(url, mover, page.id);
    await until(() => m.snapshot.status === "saved");
    type(m.doc, "BOARD-ONLY: we are selling the company");
    await until(() => m.snapshot.status === "saved");
    expect(await rawSocket(url, stale)).toEqual({ code: CLOSE.unauthorised, messages: 0 });
  });

  it("a space made private by its manager stops streaming to an org reader who had it open", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const reader = await seedPerson(org);
    const space = await seedSpace(org, { visibility: "org", members: [[manager.id, "manage"]] });
    const page = await seedPage(org, space.id, { authorId: manager.id, markdown: "Hello.\n" });
    const { url } = await serve();
    const r = client(url, { userId: reader.id, organisationId: org.id, pageId: page.id }, { canEdit: false });
    clients.push(r);
    await until(() => r.provider.snapshot.status === "saved");
    await db().update(spaces).set({ visibility: "private" }).where(eq(spaces.id, space.id));
    expect(await collabTokenFor(db(), reader, page.id)).toBeNull();

    const m = client(url, { userId: manager.id, organisationId: org.id, pageId: page.id }, { canEdit: true });
    clients.push(m);
    await until(() => m.provider.snapshot.status === "saved");
    type(m.provider.doc, "PRIVATE-NOW");
    await until(() => m.provider.snapshot.status === "saved");
    await sleep(500);
    expect(paragraphs(r.provider.doc)).not.toContain("PRIVATE-NOW");
  });

  it("an editor whose right drops to read is closed, comes back read only, and keeps watching", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const editor = await seedPerson(org);
    const space = await seedSpace(org, { visibility: "private", members: [[manager.id, "manage"], [editor.id, "edit"]] });
    const page = await seedPage(org, space.id, { authorId: manager.id, markdown: "Start.\n" });
    const { url } = await serve();
    const e = browser(url, editor, page.id);
    await until(() => e.snapshot.status === "saved" && e.canEdit);

    await db().update(spaceMembers).set({ spaceRight: "read" }).where(and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.userId, editor.id)));
    await until(() => e.snapshot.status === "saved" && !e.canEdit, 10_000, "back, read only");
    type(e.doc, "NOT-MINE-TO-WRITE");
    await sleep(500);
    expect(paragraphs(await storedDoc(page.id))).not.toContain("NOT-MINE-TO-WRITE");

    const m = browser(url, manager, page.id);
    await until(() => m.snapshot.status === "saved");
    type(m.doc, "still streaming to readers");
    await until(() => paragraphs(e.doc).includes("still streaming to readers"), 5000, "the reader still watching");
  });

  it("an editor of a page put in the trash is closed and comes back read only", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const space = await seedSpace(org, { visibility: "private", members: [[manager.id, "manage"]] });
    const page = await seedPage(org, space.id, { authorId: manager.id, markdown: "Start.\n" });
    const { url } = await serve();
    const e = browser(url, manager, page.id);
    await until(() => e.snapshot.status === "saved" && e.canEdit);

    await trashPage(db(), manager, page.id);
    await until(() => e.snapshot.status === "saved" && !e.canEdit, 10_000, "back, read only");
    type(e.doc, "TYPED-IN-THE-TRASH");
    await sleep(500);
    expect(paragraphs(await storedDoc(page.id))).not.toContain("TYPED-IN-THE-TRASH");
  });

  it("an editor with a page open when its space is archived is closed and comes back read only: what they typed is a version, and nothing after lands until it is restored", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const editor = await seedPerson(org);
    const space = await seedSpace(org, { visibility: "org", members: [[manager.id, "manage"], [editor.id, "edit"]] });
    const page = await seedPage(org, space.id, { authorId: manager.id, markdown: "Start.\n" });
    const { url } = await serve();
    const e = browser(url, editor, page.id);
    await until(() => e.snapshot.status === "saved" && e.canEdit);
    type(e.doc, "TYPED-BEFORE-THE-ARCHIVE");
    await until(() => e.snapshot.status === "saved" && !e.snapshot.unsaved);

    await archiveSpace(db(), manager, space.id);
    // Cut inside the archive's own transaction: a version, and the page is not live.
    const cut = await versionRows(page.id);
    expect(cut.at(-1)!.markdown).toContain("TYPED-BEFORE-THE-ARCHIVE");
    expect(await stateOf(page.id)).toMatchObject({ state: "idle" });
    // 0095's notice closes the connection let in to edit; its provider's fresh token is a read-only one.
    await until(() => !e.canEdit, 5000, "the editor came back read only");
    type(e.doc, "TYPED-AFTER-THE-ARCHIVE");
    await sleep(1500);
    expect(paragraphs(await storedDoc(page.id))).not.toContain("TYPED-AFTER-THE-ARCHIVE");
    expect(await versionRows(page.id)).toHaveLength(cut.length);

    await unarchiveSpace(db(), manager, space.id);
    const again = browser(url, editor, page.id);
    await until(() => again.snapshot.status === "saved" && again.canEdit);
    type(again.doc, "TYPED-ONCE-RESTORED");
    await until(async () => paragraphs(await storedDoc(page.id)).includes("TYPED-ONCE-RESTORED"), 5000, "the edit after the restore");
  });
});
