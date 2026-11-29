import { and, asc, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { commentAccess } from "@/lib/comments/access";
import { addComment, deleteComment, setResolved } from "@/lib/comments/write";
import { proposeEdit, withdrawProposal } from "@/lib/proposals/write";
import { getDb, pgClient } from "@/lib/db/client";
import { audit, blobRefs, comments, commentThreads, notifications, pages, proposals, roomEntries, rooms, shares, spaceMembers, spaces, users, versions } from "@/lib/db/schema";
import { wholeGraph } from "@/lib/graph/query";
import { newId } from "@/lib/ids";
import { backlinks } from "@/lib/links/queries";
import { deliverable } from "@/lib/outsiders/deliver";
import { spaceSummaries } from "@/lib/pages/overview";
import { changedPages, getPage, readablePages, recentPages, TRASH_DAYS } from "@/lib/pages/queries";
import { createPage, trashPage } from "@/lib/pages/write";
import { createRoom, deleteRoom, listRooms, publishRoom, renameRoom, restoreRoom, roomFor, unpublishRoom } from "@/lib/rooms/rooms";
import { search } from "@/lib/search/query";
import { shareByToken, shareState } from "@/lib/shares/share";
import { sharedWithMe } from "@/lib/shares/read";
import { createShare, revokeShare } from "@/lib/shares/write";
import { organisationTemplates } from "@/lib/templates/list";
import { writeDoc } from "@/lib/test/rooms";
import { seedOrg, seedPage, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { pageAccess, requireOpenSpace, spaceForAiWrite, SpaceClosedError } from "@/lib/write/access";
import { createSessionHooks } from "@/lib/write/session";
import { liveText, stateOf, type as typeLive, versionRows } from "@/lib/write/test-fixtures";
import { insertVersion } from "@/lib/write/versions";
import { writePage } from "@/lib/write/write";
import { withPageLock } from "@/lib/doc/log";
import { ArchivedError, canEditPages, getSpace, listSpaces, type Viewer } from "./access";
import { typeCollection } from "./collection";
import { spaceCollaboration } from "./collaboration";
import { archivedSpaces, archiveSpace, closedCounts, openShares, deletedSpaces, deleteSpace, removeDeletedSpaces, restoreDeletedSpace, spaceHoldings, unarchiveSpace } from "./lifecycle";
import { moveTargets } from "./move-targets";
import { setMemberRight, setSpaceVisibility } from "./write";

/**
 * Archiving and deleting a space (0094, ./lifecycle.ts). What is proved: who may do each and who is refused; that an
 * archived space is read only and out of every list, search, graph and feed while still opening by its address; that
 * a deleted space is gone for everyone, with its rooms and shares, and comes back exactly as it was; and that the
 * final removal takes its pages and files and nothing of any other space.
 */

const db = () => getDb();

interface World {
  org: Org;
  admin: Viewer & { name: string; email: string };
  manager: Viewer & { name: string; email: string };
  editor: Viewer & { name: string; email: string };
  reader: Viewer & { name: string; email: string };
  space: { id: string; slug: string; name: string };
  pageId: string;
}

/** An organisation-wide team space with a manager, an editor and a page that says "quarterly pangolin". */
async function world(opts: { visibility?: "org" | "admins" | "private"; kind?: "team" | "client" } = {}): Promise<World> {
  const org = await seedOrg();
  const admin = await seedPerson(org, { role: "admin", name: "Ada Admin" });
  const manager = await seedPerson(org, { name: "Mo Manager" });
  const editor = await seedPerson(org, { name: "Ed Editor" });
  const reader = await seedPerson(org, { name: "Rae Reader" });
  const space = await seedSpace(org, { kind: opts.kind ?? "team", visibility: opts.visibility ?? "org", name: "Handbook", members: [[manager.id, "manage"], [editor.id, "edit"]] });
  const pageId = await writeDoc(org, space.id, manager as never, "Holiday rota", "# Holiday rota\n\nThe quarterly pangolin rota.");
  return { org, admin, manager, editor, reader, space, pageId };
}

const actions = async (spaceId: string) => (await db().select({ action: audit.action }).from(audit).where(and(eq(audit.subjectKind, "space"), eq(audit.subjectId, spaceId))).orderBy(asc(audit.createdAt))).map((a) => a.action);
const noticesTo = async (userId: string) => (await db().select({ kind: notifications.kind }).from(notifications).where(eq(notifications.userId, userId))).map((n) => n.kind);
const actor = (v: Viewer) => ({ id: v.id, kind: "person" as const });

describe("archiving a space", () => {
  it("is its managers' alone: an editor is refused, a stranger finds nothing, and nothing changes for either", async () => {
    const w = await world({ visibility: "private" });
    await expect(archiveSpace(db(), w.editor, w.space.id)).rejects.toThrow(/Only the people managing this space/);
    await expect(archiveSpace(db(), w.reader, w.space.id)).rejects.toThrow(/does not exist, or you cannot open it/);
    // A manager of the organisation who is not in a private space cannot see it, let alone archive it.
    await expect(archiveSpace(db(), w.admin, w.space.id)).rejects.toThrow(/does not exist, or you cannot open it/);
    expect((await getSpace(db(), w.manager, { id: w.space.id }))!.archivedAt).toBeNull();
    expect(await actions(w.space.id)).toEqual([]);
  });

  it("is refused for a personal space, for a space a product files into, and for an agent with no person managing beside it", async () => {
    const w = await world();
    const personal = await ensurePersonalSpace(db(), w.manager as never);
    await expect(archiveSpace(db(), w.manager, personal)).rejects.toThrow(/personal space stays/);
    await expect(deleteSpace(db(), w.manager, personal, "Personal")).rejects.toThrow(/personal space stays/);

    await db().update(spaces).set({ suiteApp: "fennec" }).where(eq(spaces.id, w.space.id));
    await expect(archiveSpace(db(), w.manager, w.space.id)).rejects.toThrow(/documents arriving from another Codefox product/);
    await expect(deleteSpace(db(), w.manager, w.space.id, "Handbook")).rejects.toThrow(/documents arriving from another Codefox product/);
    await db().update(spaces).set({ suiteApp: null }).where(eq(spaces.id, w.space.id));

    const agent = { ...(await seedPerson(w.org, { kind: "agent" })), kind: "agent" as const };
    const lone = await seedSpace(w.org, { visibility: "org", members: [[agent.id, "manage"]] });
    await expect(archiveSpace(db(), agent, lone.id)).rejects.toThrow(/person/i);
    expect((await getSpace(db(), agent, { id: lone.id }))!.archivedAt).toBeNull();
  });

  it("takes it out of every list, search, graph and feed, and keeps it readable by its address", async () => {
    const w = await world();
    const other = await seedSpace(w.org, { visibility: "org", name: "Open", members: [[w.manager.id, "manage"]] });
    const linking = await writeDoc(w.org, other.id, w.manager as never, "Planner", `See [[${w.space.slug}:Holiday rota]] for the quarterly pangolin.`);
    await db().update(pages).set({ templateScope: "organisation" }).where(eq(pages.id, w.pageId));
    await db().execute(sql`INSERT INTO page_visits (organisation_id, user_id, page_id, visited_at) VALUES (${w.org.id}, ${w.reader.id}, ${w.pageId}, now())`);

    const seen = async () => ({
      listed: (await listSpaces(db(), w.reader)).some((s) => s.id === w.space.id),
      collection: (await typeCollection(db(), w.reader, null)).rows.some((r) => r.space.id === w.space.id),
      tree: (await readablePages(db(), w.reader)).some((p) => p.id === w.pageId),
      recent: (await recentPages(db(), w.reader)).some((p) => p.id === w.pageId),
      changed: (await changedPages(db(), w.reader)).some((p) => p.id === w.pageId),
      summaries: (await spaceSummaries(db(), w.reader)).has(w.space.id),
      search: (await search(db(), w.reader, "pangolin")).hits.some((h) => h.id === w.pageId),
      graph: (await wholeGraph(db(), w.reader)).spaces.some((s) => s.id === w.space.id),
      templates: (await organisationTemplates(db(), w.reader)).some((t) => t.id === w.pageId),
      moveTo: (await moveTargets(db(), w.editor, other.id)).some((t) => t.space.id === w.space.id),
    });
    expect(await seen()).toEqual({ listed: true, collection: true, tree: true, recent: true, changed: true, summaries: true, search: true, graph: true, templates: true, moveTo: true });

    expect(await archiveSpace(db(), w.manager, w.space.id)).toMatchObject({ name: "Handbook", changed: true });
    expect(await seen()).toEqual({ listed: false, collection: false, tree: false, recent: false, changed: false, summaries: false, search: false, graph: false, templates: false, moveTo: false });

    // Nobody loses reading: the space and its page still open, read only, and the link into it still lands.
    const view = (await getSpace(db(), w.reader, { slug: w.space.slug }))!;
    expect(view.archivedAt).toBeInstanceOf(Date);
    expect((await getPage(db(), w.reader, w.pageId))!.title).toBe("Holiday rota");
    expect((await backlinks(db(), w.reader, w.pageId))!.some((b) => b.from.id === linking)).toBe(true);
    // It is in the Archived view of everyone who reads it, and only its managers may restore it there.
    expect((await archivedSpaces(db(), w.reader)).map((a) => [a.space.id, a.canRestore, a.archivedBy])).toEqual([[w.space.id, false, "Mo Manager"]]);
    expect((await archivedSpaces(db(), w.manager))[0]).toMatchObject({ canRestore: true, pages: 1 });
    expect(await closedCounts(db(), w.reader)).toEqual({ archived: 1, deleted: 0 });
    expect(await actions(w.space.id)).toEqual(["space.archived"]);
    // Its other members are told, the one who did it is not.
    expect(await noticesTo(w.editor.id)).toContain("space.archived");
    expect(await noticesTo(w.manager.id)).not.toContain("space.archived");
  });

  it("makes it read only for everyone, its managers included, by every way in", async () => {
    const w = await world();
    await archiveSpace(db(), w.manager, w.space.id);
    const view = (await getSpace(db(), w.manager, { id: w.space.id }))!;
    expect(view).toMatchObject({ right: "read", heldRight: "manage" });
    expect(canEditPages(view)).toBe(false);

    // The editor's screens: a new page, a trashed page.
    await expect(createPage(db(), w.editor, { spaceId: w.space.id, title: "New" })).rejects.toThrow(ArchivedError);
    await expect(trashPage(db(), w.manager, w.pageId)).rejects.toThrow(/archived/);
    // The write path, a person's and an AI's.
    const access = (await pageAccess(db(), { organisationId: w.org.id, actor: actor(w.manager), pageId: w.pageId }))!;
    expect(access).toMatchObject({ right: "read", archived: true });
    const written = await writePage({ actor: actor(w.manager), organisationId: w.org.id, pageId: w.pageId, baseVersion: 1, markdown: "# Changed", channel: "import", idempotencyKey: newId("job") });
    expect(written).toMatchObject({ ok: false, reason: "forbidden" });
    expect((written as { message: string }).message).toMatch(/archived/);
    const viaAi = await writePage({ actor: actor(w.manager), organisationId: w.org.id, pageId: w.pageId, baseVersion: 1, markdown: "# Changed", channel: "mcp", idempotencyKey: newId("job") });
    expect(viaAi).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await spaceForAiWrite(db(), w.space.id)).toMatchObject({ archived: true });
    // Comments and suggestions, which a reader could make before.
    expect(await spaceCollaboration(db(), w.space.id)).toMatchObject({ commentsFrom: "editors", suggestionsFrom: "editors" });
    expect((await commentAccess(db(), { organisationId: w.org.id, actor: actor(w.reader), pageId: w.pageId }))!.canComment).toBe(false);
    expect((await commentAccess(db(), { organisationId: w.org.id, actor: actor(w.manager), pageId: w.pageId }))!.canComment).toBe(false);
    // Its people and its settings.
    await expect(setMemberRight(db(), w.manager, w.space.id, w.reader.id, "edit")).rejects.toThrow(/archived/);
    await expect(setSpaceVisibility(db(), w.manager, w.space.id, "private")).rejects.toThrow(/archived/);
    // And the last check under any writer that asks nobody: a new page, a new version.
    await expect(requireOpenSpace(db(), { spaceId: w.space.id })).rejects.toThrow(SpaceClosedError);
    await expect(
      db().transaction((tx) => withPageLock(tx, w.pageId, (ptx) => insertVersion(ptx, { organisationId: w.org.id, pageId: w.pageId, markdown: "x", authorIds: [w.manager.id], channel: "import" }))),
    ).rejects.toThrow(SpaceClosedError);
    expect((await db().select().from(versions).where(eq(versions.pageId, w.pageId))).length).toBe(1);
  });

  it("keeps its rooms open and theirs to close, and restores as it was", async () => {
    const w = await world({ kind: "client" });
    const roomId = await createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Proposal", preparedFor: null });
    await archiveSpace(db(), w.manager, w.space.id);
    const [room] = await db().select().from(rooms).where(eq(rooms.id, roomId));
    expect(room!.deletedAt).toBeNull();
    // Its managers still see and manage the room; an editor who does not own it no longer does.
    expect((await roomFor(db(), w.manager, roomId))!.manage).toBe(true);
    expect((await listRooms(db(), w.manager)).map((r) => r.id)).toContain(roomId);
    expect(await roomFor(db(), w.editor, roomId)).toBeNull();

    // An editor cannot restore it; a manager can, and it is as it was.
    await expect(unarchiveSpace(db(), w.editor, w.space.id)).rejects.toThrow(/Only the people managing/);
    expect(await unarchiveSpace(db(), w.manager, w.space.id)).toMatchObject({ changed: true });
    const back = (await getSpace(db(), w.editor, { id: w.space.id }))!;
    expect(back).toMatchObject({ archivedAt: null, right: "edit" });
    expect((await listSpaces(db(), w.reader)).some((s) => s.id === w.space.id)).toBe(true);
    expect(await spaceCollaboration(db(), w.space.id)).toMatchObject({ commentsFrom: "readers" });
    await expect(createPage(db(), w.editor, { spaceId: w.space.id, title: "New again" })).resolves.toBeTruthy();
    expect(await actions(w.space.id)).toEqual(["space.archived", "space.unarchived"]);
    // Archiving twice, or restoring one that is not archived, changes nothing and writes nothing.
    expect(await unarchiveSpace(db(), w.manager, w.space.id)).toMatchObject({ changed: false });
    expect((await actions(w.space.id)).length).toBe(2);
  });
});

describe("an archived space's shares and rooms", () => {
  it("can be stopped by its managers, and nothing can be started there", async () => {
    const w = await world({ kind: "client", visibility: "private" });
    await db().update(spaces).set({ allowOutsideSharing: true }).where(eq(spaces.id, w.space.id));
    const made = await createShare(db(), w.editor, w.pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null });
    const other = await createShare(db(), w.editor, w.pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: "second" });
    if (!made.ok || !other.ok) throw new Error("the shares were not made");
    const token = made.link!.split("/").filter(Boolean).pop()!;
    const roomId = await createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Proposal", preparedFor: null });
    const deletedRoom = await createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Gone", preparedFor: null });
    await deleteRoom(db(), w.manager, deletedRoom);
    await archiveSpace(db(), w.manager, w.space.id);

    // Starting: no new share, no new room, no change to a room, no deleted room brought back.
    expect(await createShare(db(), w.manager, w.pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null })).toMatchObject({ ok: false });
    await expect(createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Another", preparedFor: null })).rejects.toThrow();
    await expect(renameRoom(db(), w.manager, roomId, "Renamed")).rejects.toThrow(/space is archived/);
    await expect(publishRoom(db(), w.manager, roomId, "named", { items: 1, lockedForEveryone: 0 })).rejects.toThrow(/space is archived/);
    await expect(restoreRoom(db(), w.manager, deletedRoom)).rejects.toThrow(/space is archived/);

    // Its managers are shown what is still shared, and nobody else is.
    expect((await openShares(db(), w.manager, w.space.id)).map((o) => [o.id, o.page, o.reaches])).toEqual([[made.shareId, "Holiday rota", "Anyone with the link"], [other.shareId, "Holiday rota", "Anyone with the link (second)"]]);
    expect(await openShares(db(), w.editor, w.space.id)).toEqual([]);
    expect(await openShares(db(), w.admin, w.space.id)).toEqual([]);
    // Stopping a share: its managers only. The editor who made it reads the space now and is refused.
    expect(await revokeShare(db(), w.editor, made.shareId)).toMatchObject({ ok: false, message: expect.stringMatching(/Only the people managing an archived space/) });
    expect(await revokeShare(db(), w.reader, made.shareId)).toMatchObject({ ok: false });
    expect(shareState((await shareByToken(db(), token))!)).toBe("live");
    expect(await revokeShare(db(), w.manager, made.shareId)).toEqual({ ok: true });
    expect(shareState((await shareByToken(db(), token))!)).toBe("revoked");
    // The other share was not touched.
    expect((await db().select().from(shares).where(eq(shares.id, other.shareId)))[0]!.revokedAt).toBeNull();

    // Closing a room: unpublishing and deleting, by its managers; an editor who does not own it cannot reach it.
    await expect(unpublishRoom(db(), w.editor, roomId)).rejects.toThrow(/does not exist, or you cannot open it/);
    await unpublishRoom(db(), w.manager, roomId);
    expect((await db().select().from(rooms).where(eq(rooms.id, roomId)))[0]!.expiresAt).not.toBeNull();
    await deleteRoom(db(), w.manager, roomId);
    expect((await db().select().from(rooms).where(eq(rooms.id, roomId)))[0]!.deletedAt).not.toBeNull();
    // Nothing about the space itself moved.
    expect((await getSpace(db(), w.manager, { id: w.space.id }))!.archivedAt).not.toBeNull();
  });
});

describe("what a space holds", () => {
  it("is counted for its managers only, and names a room elsewhere only to someone who can open that room", async () => {
    const w = await world({ kind: "client" });
    await seedPage(w.org, w.space.id, { authorId: w.manager.id, title: "Trashed" }).then((p) => db().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, p.id)));
    await createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Own room", preparedFor: null });
    const hidden = await seedSpace(w.org, { kind: "client", visibility: "private", name: "Hidden client", members: [[w.admin.id, "manage"]] });
    const theirs = await createRoom(db(), w.admin, { spaceId: hidden.id, preset: "custom", name: "Their room", preparedFor: null });
    await db().insert(roomEntries).values({ id: newId("rwh"), organisationId: w.org.id, roomId: theirs, spaceId: w.space.id, position: 0, addedBy: w.admin.id });

    await expect(spaceHoldings(db(), w.editor, w.space.id)).rejects.toThrow(/Only the people managing/);
    await expect(spaceHoldings(db(), w.admin, hidden.id)).resolves.toBeTruthy();
    const h = await spaceHoldings(db(), w.manager, w.space.id);
    expect(h).toMatchObject({ pages: 1, trashed: 1, rooms: 1, members: 2, shownIn: [], shownInOthers: 1, nameToDelete: true, cannotClose: null });
    expect(h.cannotDelete).toMatch(/1 room in another space shows pages from Handbook/);
    // Reading that room's space is not seeing its rooms: a reader there is still told a number, never the room's name.
    await db().insert(spaceMembers).values({ organisationId: w.org.id, spaceId: hidden.id, userId: w.manager.id, spaceRight: "read" });
    expect(await roomFor(db(), w.manager, theirs)).toBeNull();
    expect(await spaceHoldings(db(), w.manager, w.space.id)).toMatchObject({ shownIn: [], shownInOthers: 1 });
    // Someone who can open that room (they may edit pages in its space) is told which room it is.
    await db().update(spaceMembers).set({ spaceRight: "edit" }).where(and(eq(spaceMembers.spaceId, hidden.id), eq(spaceMembers.userId, w.manager.id)));
    expect(await spaceHoldings(db(), w.manager, w.space.id)).toMatchObject({ shownIn: [{ room: "Their room", space: "Hidden client" }], shownInOthers: 0 });
  });
});

describe("deleting a space", () => {
  it("is its managers' alone, asks for its name when it holds anything, and is refused while a room elsewhere shows its pages", async () => {
    const w = await world({ kind: "client" });
    await expect(deleteSpace(db(), w.editor, w.space.id, "Handbook")).rejects.toThrow(/Only the people managing/);
    await expect(deleteSpace(db(), w.reader, w.space.id, "Handbook")).rejects.toThrow(/Only the people managing/);
    await expect(deleteSpace(db(), w.manager, w.space.id)).rejects.toThrow(/Type the space's name, Handbook/);
    await expect(deleteSpace(db(), w.manager, w.space.id, "Handbok")).rejects.toThrow(/Type the space's name/);

    const elsewhere = await seedSpace(w.org, { kind: "client", visibility: "org", name: "Other client", members: [[w.manager.id, "manage"]] });
    const theirs = await createRoom(db(), w.manager, { spaceId: elsewhere.id, preset: "custom", name: "Their room", preparedFor: null });
    const entry = newId("rwh");
    await db().insert(roomEntries).values({ id: entry, organisationId: w.org.id, roomId: theirs, spaceId: w.space.id, position: 0, addedBy: w.manager.id });
    await expect(deleteSpace(db(), w.manager, w.space.id, "Handbook")).rejects.toThrow(/room in another space shows pages/);
    expect(await getSpace(db(), w.manager, { id: w.space.id })).not.toBeNull();
    expect(await actions(w.space.id)).toEqual([]);

    // Taken out of that room, it goes; an empty space goes without its name.
    await db().update(roomEntries).set({ removedAt: new Date(), removedBy: w.manager.id }).where(eq(roomEntries.id, entry));
    await expect(deleteSpace(db(), w.manager, w.space.id, "  handbook ")).resolves.toMatchObject({ name: "Handbook" });
    const empty = await seedSpace(w.org, { visibility: "org", name: "Empty", members: [[w.manager.id, "manage"]] });
    await expect(deleteSpace(db(), w.manager, empty.id)).resolves.toMatchObject({ name: "Empty" });
  });

  it("takes it from everyone at once, with its rooms and its shares, and tells its members", async () => {
    const w = await world({ kind: "client", visibility: "private" });
    await db().update(spaces).set({ allowOutsideSharing: true }).where(eq(spaces.id, w.space.id));
    const link = await createShare(db(), w.editor, w.pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null });
    const colleague = await createShare(db(), w.editor, w.pageId, { kind: "member", email: w.reader.email, version: 1 });
    expect([link, colleague].map((m) => (m.ok ? "made" : m.message))).toEqual(["made", "made"]);
    const token = (link as { link: string }).link.split("/").filter(Boolean).pop()!;
    const live = await createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Live room", preparedFor: null });
    const gone = await createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Deleted before", preparedFor: null });
    await db().update(rooms).set({ deletedAt: new Date(Date.now() - 86_400_000), deletedBy: w.manager.id }).where(eq(rooms.id, gone));
    await db().execute(sql`INSERT INTO space_pins (organisation_id, user_id, space_id) VALUES (${w.org.id}, ${w.reader.id}, ${w.space.id})`);
    expect(await shareByToken(db(), token)).not.toBeNull();
    expect((await sharedWithMe(db(), w.reader)).length).toBe(1);

    await deleteSpace(db(), w.manager, w.space.id, "Handbook");

    for (const who of [w.manager, w.editor, w.reader, w.admin]) {
      expect(await getSpace(db(), who, { id: w.space.id }), who.name).toBeNull();
      expect(await getSpace(db(), who, { slug: w.space.slug }), who.name).toBeNull();
      expect(await getPage(db(), who, w.pageId), who.name).toBeNull();
      expect((await listSpaces(db(), who)).some((s) => s.id === w.space.id), who.name).toBe(false);
      expect((await listSpaces(db(), who, { archived: "only" })).some((s) => s.id === w.space.id), who.name).toBe(false);
      expect((await search(db(), who, "pangolin")).hits.length, who.name).toBe(0);
      expect(await pageAccess(db(), { organisationId: w.org.id, actor: actor(who), pageId: w.pageId }), who.name).toBeNull();
    }
    expect(await spaceForAiWrite(db(), w.space.id)).toBeNull();
    await expect(requireOpenSpace(db(), { pageId: w.pageId })).rejects.toThrow(/deleted/);
    // Nothing of it leaves: the link answers as an unknown one, the colleague's share is gone, no version is delivered.
    expect(await shareByToken(db(), token)).toBeNull();
    expect((await sharedWithMe(db(), w.reader)).length).toBe(0);
    expect(await deliverable(db(), { organisationId: w.org.id, pageId: w.pageId }, "latest")).toMatchObject({ ok: false, reason: "gone" });
    // Its live room closed at the instant the space went; the one deleted before keeps its own day.
    const [space] = await db().select().from(spaces).where(eq(spaces.id, w.space.id));
    const closed = await db().select().from(rooms).where(eq(rooms.spaceId, w.space.id));
    expect(closed.find((r) => r.id === live)!.deletedAt).not.toBeNull();
    expect((await db().execute(sql`SELECT count(*)::int AS n FROM rooms r JOIN spaces s ON s.id = r.space_id WHERE s.id = ${w.space.id} AND r.deleted_at = s.deleted_at`)) as unknown as Array<{ n: number }>).toEqual([{ n: 1 }]);
    expect(space).toMatchObject({ deletedBy: w.manager.id, removedAt: null });
    expect((await db().execute(sql`SELECT 1 FROM space_pins WHERE space_id = ${w.space.id}`)) as unknown as unknown[]).toEqual([]);
    expect(await actions(w.space.id)).toEqual(["space.deleted"]);
    expect(await noticesTo(w.editor.id)).toContain("space.deleted");
  });

  it("is listed for, and restored by, its managers and a manager of the organisation who could open it, and nobody else", async () => {
    const w = await world({ kind: "client" });
    const room = await createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Live room", preparedFor: null });
    const before = await createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Deleted before", preparedFor: null });
    await db().update(rooms).set({ deletedAt: new Date(Date.now() - 86_400_000), deletedBy: w.manager.id }).where(eq(rooms.id, before));
    const secret = await seedSpace(w.org, { visibility: "private", name: "Secret", members: [[w.manager.id, "manage"]] });
    await deleteSpace(db(), w.manager, w.space.id, "Handbook");
    await deleteSpace(db(), w.manager, secret.id);

    expect((await deletedSpaces(db(), w.manager)).map((d) => d.name).sort()).toEqual(["Handbook", "Secret"]);
    // A manager of the organisation sees the one on a rung they could open, never the private one.
    expect((await deletedSpaces(db(), w.admin)).map((d) => d.name)).toEqual(["Handbook"]);
    expect(await deletedSpaces(db(), w.editor)).toEqual([]);
    expect(await deletedSpaces(db(), w.reader)).toEqual([]);
    expect(await closedCounts(db(), w.editor)).toEqual({ archived: 0, deleted: 0 });
    const [listed] = (await deletedSpaces(db(), w.manager)).filter((d) => d.name === "Handbook");
    expect(listed).toMatchObject({ pages: 1, rooms: 1, deletedBy: "Mo Manager" });
    expect(Math.round((listed!.removedOn.getTime() - listed!.deletedAt.getTime()) / 86_400_000)).toBe(TRASH_DAYS);

    await expect(restoreDeletedSpace(db(), w.editor, w.space.id)).rejects.toThrow(/does not exist, or you cannot open it/);
    await expect(restoreDeletedSpace(db(), w.admin, secret.id)).rejects.toThrow(/does not exist, or you cannot open it/);
    expect(await getSpace(db(), w.manager, { id: w.space.id })).toBeNull();

    // The organisation's manager restores it: it is back as it was, with the room that closed with it and not the older one.
    expect(await restoreDeletedSpace(db(), w.admin, w.space.id)).toMatchObject({ name: "Handbook", slug: w.space.slug, rooms: 1 });
    expect((await getSpace(db(), w.editor, { slug: w.space.slug }))!.right).toBe("edit");
    expect((await getPage(db(), w.reader, w.pageId))!.title).toBe("Holiday rota");
    const now = await db().select().from(rooms).where(eq(rooms.spaceId, w.space.id));
    expect(now.find((r) => r.id === room)!.deletedAt).toBeNull();
    expect(now.find((r) => r.id === before)!.deletedAt).not.toBeNull();
    expect(await actions(w.space.id)).toEqual(["space.deleted", "space.restored"]);
    await expect(restoreDeletedSpace(db(), w.admin, w.space.id)).rejects.toThrow(/does not exist/);
  });
});

describe("the final removal of a deleted space", () => {
  it("takes its pages and files after the trash's days and nothing of any other space, and keeps the row unreadable", async () => {
    const w = await world({ kind: "client" });
    await db().update(spaces).set({ linkedRecordId: "co_42" }).where(eq(spaces.id, w.space.id));
    const room = await createRoom(db(), w.manager, { spaceId: w.space.id, preset: "custom", name: "Its room", preparedFor: null });
    const child = await seedPage(w.org, w.space.id, { authorId: w.manager.id, title: "Child", parentId: w.pageId });
    await db().execute(sql`INSERT INTO blobs (hash, size, content_type) VALUES (${"a".repeat(64)}, 4, 'image/png') ON CONFLICT DO NOTHING`);
    await db().insert(blobRefs).values({ organisationId: w.org.id, hash: "a".repeat(64), pageId: child.id } as never);
    const keeper = await seedSpace(w.org, { visibility: "org", name: "Keeper", members: [[w.manager.id, "manage"]] });
    const kept = await writeDoc(w.org, keeper.id, w.manager as never, "Kept", `Links to [[${w.space.slug}:Holiday rota]].`);
    const fresh = await seedSpace(w.org, { visibility: "org", name: "Fresh", members: [[w.manager.id, "manage"]] });
    const freshPage = await seedPage(w.org, fresh.id, { authorId: w.manager.id });
    await deleteSpace(db(), w.manager, w.space.id, "Handbook");
    await deleteSpace(db(), w.manager, fresh.id, "Fresh");

    // Within its days nothing goes.
    expect(await removeDeletedSpaces(db())).toEqual({ removed: [] });
    await db().execute(sql`UPDATE spaces SET deleted_at = now() - make_interval(days => ${TRASH_DAYS + 1}) WHERE id = ${w.space.id}`);
    expect((await removeDeletedSpaces(db())).removed).toEqual([w.space.id]);

    expect(await db().select().from(pages).where(eq(pages.spaceId, w.space.id))).toEqual([]);
    expect(await db().select().from(versions).where(eq(versions.pageId, w.pageId))).toEqual([]);
    expect(await db().select().from(blobRefs).where(eq(blobRefs.pageId, child.id))).toEqual([]);
    expect(await db().select().from(spaceMembers).where(eq(spaceMembers.spaceId, w.space.id))).toEqual([]);
    const [row] = await db().select().from(spaces).where(eq(spaces.id, w.space.id));
    expect(row!.removedAt).toBeInstanceOf(Date);
    expect(row!.slug).toMatch(/^removed-/);
    expect(row!.linkedRecordId).toBeNull();
    // Its room's row stays, deleted, so its history does (0044).
    expect((await db().select().from(rooms).where(eq(rooms.id, room)))[0]!.deletedAt).not.toBeNull();
    expect((await actions(w.space.id)).at(-1)).toBe("space.removed");
    // It is past restoring, and listed for nobody.
    await expect(restoreDeletedSpace(db(), w.manager, w.space.id)).rejects.toThrow(/does not exist/);
    expect((await deletedSpaces(db(), w.manager)).map((d) => d.name)).toEqual(["Fresh"]);
    // Nothing else moved: the page that linked to it, and the space deleted today.
    expect((await getPage(db(), w.manager, kept))!.title).toBe("Kept");
    expect((await db().select().from(pages).where(eq(pages.id, freshPage.id))).length).toBe(1);
    expect(await removeDeletedSpaces(db())).toEqual({ removed: [] });
    // Its address is free again.
    const { createSpace } = await import("./write");
    expect((await createSpace(db(), w.manager, { name: "Handbook", kind: "team", visibility: "org" })).slug).not.toMatch(/removed/);
  });

  it("removes a space that held nothing, and an archived one that was deleted", async () => {
    const w = await world();
    const empty = await seedSpace(w.org, { visibility: "org", name: "Empty", members: [[w.manager.id, "manage"]] });
    await deleteSpace(db(), w.manager, empty.id);
    await archiveSpace(db(), w.manager, w.space.id);
    await deleteSpace(db(), w.manager, w.space.id, "Handbook");
    await db().execute(sql`UPDATE spaces SET deleted_at = now() - make_interval(days => ${TRASH_DAYS + 1}) WHERE id IN (${empty.id}, ${w.space.id})`);
    expect((await removeDeletedSpaces(db())).removed.sort()).toEqual([empty.id, w.space.id].sort());
    expect(await db().select().from(pages).where(eq(pages.spaceId, w.space.id))).toEqual([]);
    expect((await archivedSpaces(db(), w.manager)).length).toBe(0);
  });

  it("leaves a space whose pages a live room elsewhere has come to show", async () => {
    const w = await world({ kind: "client" });
    await deleteSpace(db(), w.manager, w.space.id, "Handbook");
    const elsewhere = await seedSpace(w.org, { kind: "client", visibility: "org", name: "Other", members: [[w.manager.id, "manage"]] });
    const theirs = await createRoom(db(), w.manager, { spaceId: elsewhere.id, preset: "custom", name: "Their room", preparedFor: null });
    await db().insert(roomEntries).values({ id: newId("rwh"), organisationId: w.org.id, roomId: theirs, spaceId: w.space.id, position: 0, addedBy: w.manager.id });
    await db().execute(sql`UPDATE spaces SET deleted_at = now() - make_interval(days => ${TRASH_DAYS + 1}) WHERE id = ${w.space.id}`);
    expect(await removeDeletedSpaces(db())).toEqual({ removed: [] });
    expect((await db().select().from(pages).where(eq(pages.spaceId, w.space.id))).length).toBe(1);
  });
});

describe("a deactivated manager", () => {
  it("leaves the space to whoever else manages it", async () => {
    const w = await world();
    await db().insert(spaceMembers).values({ organisationId: w.org.id, spaceId: w.space.id, userId: w.admin.id, spaceRight: "manage" });
    await db().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, w.manager.id));
    await expect(archiveSpace(db(), w.admin, w.space.id)).resolves.toMatchObject({ changed: true });
  });
});

describe("what its author could still change in an archived space", () => {
  it("a comment is not deleted, a thread is neither resolved nor reopened, and a suggestion is not withdrawn, until it is restored", async () => {
    const w = await world();
    const page = { organisationId: w.org.id, pageId: w.pageId };
    const said = await addComment({ ...page, actor: actor(w.editor), body: "Is the rota final?", anchor: { kind: "page" }, idempotencyKey: newId("job") });
    const done = await addComment({ ...page, actor: actor(w.editor), body: "Settled.", anchor: { kind: "page" }, idempotencyKey: newId("job") });
    if (!said.ok || !done.ok) throw new Error("the comments were not made");
    expect(await setResolved({ organisationId: w.org.id, actor: actor(w.editor), threadId: done.threadId, resolved: true })).toMatchObject({ ok: true });
    const suggested = await proposeEdit({ ...page, actor: actor(w.editor), baseVersion: 1, markdown: "# Holiday rota\n\nThe quarterly aardvark rota.", idempotencyKey: newId("job") });
    if (!suggested.ok) throw new Error(suggested.message);

    await archiveSpace(db(), w.manager, w.space.id);
    const refused = { ok: false, reason: "forbidden", message: expect.stringMatching(/archived, so nothing in it can change/) };
    expect(await deleteComment({ organisationId: w.org.id, actor: actor(w.editor), commentId: said.commentId })).toMatchObject(refused);
    expect(await setResolved({ organisationId: w.org.id, actor: actor(w.editor), threadId: said.threadId, resolved: true })).toMatchObject(refused);
    expect(await setResolved({ organisationId: w.org.id, actor: actor(w.manager), threadId: done.threadId, resolved: false })).toMatchObject(refused);
    expect(await withdrawProposal({ organisationId: w.org.id, actor: actor(w.editor), proposalId: suggested.proposalId })).toMatchObject(refused);
    // As a reverter or with its text dropped, the same.
    expect(await withdrawProposal({ organisationId: w.org.id, actor: actor(w.manager), proposalId: suggested.proposalId, asReverter: true, dropText: true })).toMatchObject({ ok: false });
    // Nothing moved: the comment's words, both threads, the suggestion and its text.
    expect((await db().select().from(comments).where(eq(comments.id, said.commentId)))[0]).toMatchObject({ body: "Is the rota final?", deletedAt: null });
    const threads = await db().select().from(commentThreads).where(eq(commentThreads.pageId, w.pageId));
    expect(threads.find((t) => t.id === said.threadId)!.resolvedAt).toBeNull();
    expect(threads.find((t) => t.id === done.threadId)!.resolvedAt).not.toBeNull();
    expect((await db().select().from(proposals).where(eq(proposals.id, suggested.proposalId)))[0]).toMatchObject({ status: "open", markdown: expect.stringContaining("aardvark") });

    // Restored, each is its author's again.
    await unarchiveSpace(db(), w.manager, w.space.id);
    expect(await setResolved({ organisationId: w.org.id, actor: actor(w.editor), threadId: said.threadId, resolved: true })).toMatchObject({ ok: true });
    expect(await deleteComment({ organisationId: w.org.id, actor: actor(w.editor), commentId: said.commentId })).toMatchObject({ ok: true });
    expect(await withdrawProposal({ organisationId: w.org.id, actor: actor(w.editor), proposalId: suggested.proposalId })).toMatchObject({ ok: true });
  });
});

describe("a space archived or deleted while one of its pages is being edited", () => {
  const at = (w: World) => ({ organisationId: w.org.id, pageId: w.pageId });

  it("archive cuts the open session into a version and leaves the page idle, refuses every edit after, and a restore lets editing resume", async () => {
    const w = await world();
    const hooks = createSessionHooks(db());
    await hooks.open(w.pageId);
    expect(await typeLive(at(w), "# Holiday rota\n\nTyped just before the archive.", w.editor.id)).toMatchObject({ ok: true });
    expect(await stateOf(w.pageId)).toMatchObject({ state: "live", baseVersion: 1 });

    await archiveSpace(db(), w.manager, w.space.id);
    // Nothing typed is lost: it is the page's latest version, by the person who typed it, and the page is not live.
    const cut = await versionRows(w.pageId);
    expect(cut).toHaveLength(2);
    expect(cut[1]).toMatchObject({ number: 2, channel: "editor", authorIds: expect.arrayContaining([w.editor.id]) });
    expect(cut[1]!.markdown).toContain("Typed just before the archive.");
    expect(await stateOf(w.pageId)).toMatchObject({ state: "idle", baseVersion: 2 });

    // An edit from a connection still open is refused under the page lock, and nothing of it is kept.
    expect(await typeLive(at(w), "# Holiday rota\n\nTyped after the archive.", w.editor.id)).toEqual({ ok: false, reason: "closed" });
    await hooks.open(w.pageId);
    expect(await typeLive(at(w), "# Holiday rota\n\nTyped after the archive.", w.editor.id)).toEqual({ ok: false, reason: "closed" });
    expect(await liveText(w.pageId)).not.toContain("after the archive");
    // The session a reader's open page holds ends cleanly, with no version: the minute sweep has nothing to fail on.
    await expect(hooks.end(w.pageId, { authorIds: [] })).resolves.toBeUndefined();
    expect(await stateOf(w.pageId)).toMatchObject({ state: "idle" });
    expect(await versionRows(w.pageId)).toHaveLength(2);

    await unarchiveSpace(db(), w.manager, w.space.id);
    await hooks.open(w.pageId);
    expect(await typeLive(at(w), "# Holiday rota\n\nTyped once it was restored.", w.editor.id)).toMatchObject({ ok: true });
    await hooks.end(w.pageId, { authorIds: [w.editor.id] });
    expect((await versionRows(w.pageId)).at(-1)!.markdown).toContain("Typed once it was restored.");
  });

  it("delete cuts the open session too, and a restore brings the page back with what was typed", async () => {
    const w = await world();
    const hooks = createSessionHooks(db());
    await hooks.open(w.pageId);
    expect(await typeLive(at(w), "# Holiday rota\n\nTyped just before the delete.", w.editor.id)).toMatchObject({ ok: true });
    await deleteSpace(db(), w.manager, w.space.id, "Handbook");
    expect((await versionRows(w.pageId)).at(-1)!.markdown).toContain("Typed just before the delete.");
    expect(await stateOf(w.pageId)).toMatchObject({ state: "idle" });
    expect(await typeLive(at(w), "# Holiday rota\n\nTyped after the delete.", w.editor.id)).toEqual({ ok: false, reason: "closed" });
    await restoreDeletedSpace(db(), w.manager, w.space.id);
    expect((await getPage(db(), w.editor, w.pageId))!.title).toBe("Holiday rota");
    await hooks.open(w.pageId);
    expect(await typeLive(at(w), "# Holiday rota\n\nTyped after the restore.", w.editor.id)).toMatchObject({ ok: true });
  });

  it("a session left live in a closed space from before this rule ends without an error, keeps its text, and is cut on restore", async () => {
    const w = await world();
    const hooks = createSessionHooks(db());
    await hooks.open(w.pageId);
    expect(await typeLive(at(w), "# Holiday rota\n\nStranded text.", w.editor.id)).toMatchObject({ ok: true });
    // As a space archived before archiving cut its sessions: the column set, the session untouched.
    await db().update(spaces).set({ archivedAt: new Date() }).where(eq(spaces.id, w.space.id));
    await expect(hooks.end(w.pageId, { authorIds: [w.editor.id] })).resolves.toBeUndefined();
    expect(await versionRows(w.pageId)).toHaveLength(1);
    expect(await stateOf(w.pageId)).toMatchObject({ state: "live" });
    // Deleting it now does not trip on that session either.
    await deleteSpace(db(), w.manager, w.space.id, "Handbook");
    await restoreDeletedSpace(db(), w.manager, w.space.id);
    await unarchiveSpace(db(), w.manager, w.space.id);
    await hooks.end(w.pageId, { authorIds: [w.editor.id] });
    expect((await versionRows(w.pageId)).at(-1)!.markdown).toContain("Stranded text.");
    expect(await stateOf(w.pageId)).toMatchObject({ state: "idle" });
  });

  it("archiving, deleting and restoring are announced to the collab service at commit (0095)", async () => {
    const w = await world();
    const heard: string[] = [];
    const listener = pgClient();
    const sub = await listener.listen("library_access", (orgId) => heard.push(orgId));
    try {
      const count = () => heard.filter((o) => o === w.org.id).length;
      const next = async (change: () => Promise<unknown>) => {
        const before = count();
        await change();
        for (let i = 0; i < 50 && count() === before; i++) await new Promise((r) => setTimeout(r, 40));
        return count() > before;
      };
      expect(await next(() => archiveSpace(db(), w.manager, w.space.id))).toBe(true);
      expect(await next(() => unarchiveSpace(db(), w.manager, w.space.id))).toBe(true);
      expect(await next(() => deleteSpace(db(), w.manager, w.space.id, "Handbook"))).toBe(true);
      expect(await next(() => restoreDeletedSpace(db(), w.manager, w.space.id))).toBe(true);
    } finally {
      await sub.unlisten();
    }
  });
});
