/**
 * The Owner reading it may not be in a private space, so nothing in one is named. No link, token or
 * address leaves.
 */
import { and, eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, pages, rooms, shares, spaces } from "@/lib/db/schema";
import { invite } from "@/lib/rooms/invitees";
import { createRoom } from "@/lib/rooms/rooms";
import { asBefore0096 } from "@/lib/test/rooms";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { write } from "@/lib/write/test-fixtures";
import { readOutsideShares, stopOutsideShare } from "./outside-shares";
import { createShare } from "./write";

const db = () => getDb();
type Person = Awaited<ReturnType<typeof seedPerson>>;
let org: Org;
let ada: Person;
let open: string;
let hidden: string;

async function doc(spaceId: string, title: string): Promise<string> {
  const pageId = `pge_${Math.random().toString(36).slice(2, 14)}`;
  await db().insert(pages).values({ id: pageId, organisationId: org.id, spaceId, sortKey: "a0", kind: "doc", title });
  await write({ organisationId: org.id, pageId, userId: ada.id }, `# ${title}`, { baseVersion: null });
  return pageId;
}

async function share(pageId: string, to: "link" | { colleague: string }): Promise<{ id: string; link: string | null }> {
  const made = await createShare(db(), ada, pageId, to === "link" ? { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null } : { kind: "member", email: to.colleague, version: 1 });
  if (!made.ok) throw new Error(made.message);
  return { id: made.shareId, link: made.link };
}

const mine = async () => {
  const all = (await readOutsideShares(db(), 2_000)).entries;
  const ids = new Set([
    ...(await db().select({ id: shares.id }).from(shares).where(eq(shares.organisationId, org.id))).map((row) => row.id),
    ...(await db().select({ id: rooms.id }).from(rooms).where(eq(rooms.organisationId, org.id))).map((row) => row.id),
  ]);
  return all.filter((entry) => ids.has(entry.id));
};
const by = () => ({ email: ada.email.toLowerCase(), name: "Ada Owner" });
const stop = (kind: "page_link" | "room", id: string) => stopOutsideShare(db(), { v: 1, app: "library", kind, id, by: by() });

beforeEach(async () => {
  org = await seedOrg();
  ada = await seedPerson(org, { name: "Ada Owner" });
  open = (await seedSpace(org, { name: "Handbook", visibility: "org", members: [[ada.id, "manage"]] })).id;
  hidden = (await seedSpace(org, { name: "Board", visibility: "private", members: [[ada.id, "manage"]] })).id;
  await db().update(spaces).set({ allowOutsideSharing: true }).where(inArray(spaces.id, [open, hidden]));
});

describe("what Library says is shared outside", () => {
  it("lists live links and rooms that are out, names nothing in a private space, and carries no link", async () => {
    const colleague = await seedPerson(org, { name: "Cole Colleague" });
    const priced = await share(await doc(open, "Price list"), "link");
    const secret = await share(await doc(hidden, "Settlement terms"), "link");
    await share(await doc(hidden, "For a colleague"), { colleague: colleague.email });
    const room = await asBefore0096(await createRoom(db(), ada, { spaceId: open, preset: "custom", name: "Apex room", preparedFor: null }));
    const privateRoom = await asBefore0096(await createRoom(db(), ada, { spaceId: hidden, preset: "custom", name: "Takeover room", preparedFor: null }));
    const draft = await createRoom(db(), ada, { spaceId: open, preset: "custom", name: "Draft room", preparedFor: null });
    const invited = await invite(db(), ada, room, { name: "Grace Guest", email: "grace@harbour.test", send: false });

    const all = await mine();
    expect(all.map((entry) => `${entry.kind} ${entry.id}`).sort()).toEqual([`page_link ${priced.id}`, `page_link ${secret.id}`, `room ${room}`, `room ${privateRoom}`].sort());
    expect(all.find((entry) => entry.id === priced.id)).toMatchObject({ title: "Price list", sharedBy: "Ada Owner", people: null, until: null, lastOpenedAt: null });
    expect(all.find((entry) => entry.id === room)).toMatchObject({ title: "Apex room", people: 1, manage: `/rooms/${room}` });
    expect(all.find((entry) => entry.id === secret.id)).toMatchObject({ title: null, manage: null });
    expect(all.find((entry) => entry.id === privateRoom)).toMatchObject({ title: null, manage: null });
    expect(all.some((entry) => entry.id === draft)).toBe(false);

    const sent = JSON.stringify(all);
    const tokens = [priced.link, secret.link, JSON.stringify(invited)].flatMap((text) => text?.match(/[A-Za-z0-9_-]{20,}/g) ?? []);
    expect(tokens.length).toBeGreaterThan(0);
    for (const leak of ["Settlement terms", "Takeover room", "harbour.test", "Grace", ...tokens]) expect(sent).not.toContain(leak);
  });
});

describe("a stop from Admin", () => {
  it("revokes a link in a private space too, once, under the Owner's name", async () => {
    const secret = await share(await doc(hidden, "Settlement terms"), "link");
    expect(await stop("page_link", secret.id)).toBe("stopped");
    expect(await stop("page_link", secret.id)).toBe("already");
    const [row] = await db().select({ revokedAt: shares.revokedAt, why: shares.revokedWhy }).from(shares).where(eq(shares.id, secret.id));
    expect(row!.revokedAt).not.toBeNull();
    expect(row!.why).toBe("revoked");
    const logged = await db().select({ actorId: audit.actorId, action: audit.action, detail: audit.detail }).from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.subjectId, secret.id), eq(audit.action, "share.revoked")));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ actorId: ada.id, detail: { via: "codefox-admin" } });
    expect((await mine()).some((entry) => entry.id === secret.id)).toBe(false);
  });

  it("closes a room, once, and leaves a colleague's share and a room it does not know alone", async () => {
    const colleague = await seedPerson(org, { name: "Cole Colleague" });
    const inside = await share(await doc(hidden, "For a colleague"), { colleague: colleague.email });
    const room = await asBefore0096(await createRoom(db(), ada, { spaceId: open, preset: "custom", name: "Apex room", preparedFor: null }));
    expect(await stop("room", room)).toBe("stopped");
    expect(await stop("room", room)).toBe("already");
    expect(await stop("room", "rom_nobody")).toBe("already");
    expect(await stop("page_link", inside.id)).toBe("already");
    expect(await stopOutsideShare(db(), { v: 1, app: "library", kind: "public_form", id: room, by: by() })).toBe("refused");
    const [closed] = await db().select({ expiresAt: rooms.expiresAt, deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, room));
    expect(closed!.expiresAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(closed!.deletedAt).toBeNull();
    const [kept] = await db().select({ revokedAt: shares.revokedAt }).from(shares).where(eq(shares.id, inside.id));
    expect(kept!.revokedAt).toBeNull();
    expect(await db().select({ id: audit.id }).from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.action, "room.unpublished")))).toHaveLength(1);
  });
});
