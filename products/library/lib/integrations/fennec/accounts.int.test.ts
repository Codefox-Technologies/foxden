/**
 * Whoever owns a client in Fennec, or a deal with it, works in its space here. The attacks: somebody with
 * no part in the client; somebody who takes a client on in Fennec to open a space its managers keep to
 * named people; an owner who keeps the right after the client, the link or their account is gone, or by an
 * old message sent again; and a right a person gave being changed by any of it.
 */
import { gunzipSync } from "node:zlib";
import { buildFennecAccountPeople, buildFennecCompanyEvent, buildFennecCompanyMerged } from "@codefox/shared/contracts/library-fennec.ts";
import { randomId } from "@codefox/shared/ids/index.ts";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensurePersonalSpace, findOrCreateSsoUser } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { fennecAccounts, rooms, spaceMembers, spaces } from "@/lib/db/schema";
import { startExport } from "@/lib/export/export";
import { setActive } from "@/lib/people/people";
import { createRoomFor } from "@/lib/rooms/create-for";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { deleteSpace, restoreDeletedSpace } from "@/lib/spaces/lifecycle";
import { setSpaceRecord } from "@/lib/spaces/link";
import { moveSpacesAndDeleteType } from "@/lib/spaces/type-delete";
import { companyType, listSpaceTypes } from "@/lib/spaces/types";
import { createSpace, listMembers, setMemberRight, setSpaceVisibility } from "@/lib/spaces/write";
import { seedOrg, seedPerson, type Org } from "@/lib/test/shell-factories";
import { FOLLOWS_FENNEC } from "./accounts";
import { receiveFennec } from "./receive";

/** Whether this Library is connected to Fennec. */
const paired = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/config/env", async (original) => ({
  ...(await original<object>()),
  fennecPeer: () => (paired.on ? { origin: "https://fennec.test.invalid", secret: "x" } : null),
}));

const db = () => getDb();
/** An id as Fennec makes them. */
const fen = (prefix: string) => `${prefix}_${randomId(12)}`;
type Person = Awaited<ReturnType<typeof seedPerson>>;
let org: Org;
let boss: Person;
let ruth: Person;
let cole: Person;
let company: { id: string; name: string };
let spaceId: string;
let clock = 0;

const send = async (body: unknown) => {
  const got = await receiveFennec(db(), body);
  if (!got.ok) throw new Error(got.error);
  return got.answer;
};
/** Each message a minute after the last, unless `at` says otherwise. */
const tick = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 60_000);
const owned = (people: string[], opts: { at?: Date; companyId?: string } = {}) =>
  send(buildFennecAccountPeople({ orgId: org.id, id: fen("lev"), emittedAt: opts.at ?? tick(), accounts: [{ companyId: opts.companyId ?? company.id, people }] }));
const right = async (who: Viewer, id = spaceId) => (await getSpace(db(), who, { id }))?.right ?? null;
const rows = () => db().select({ userId: spaceMembers.userId, right: spaceMembers.spaceRight, via: spaceMembers.via }).from(spaceMembers).where(eq(spaceMembers.spaceId, spaceId)).orderBy(spaceMembers.userId);

beforeEach(async () => {
  paired.on = true;
  org = await seedOrg();
  boss = await seedPerson(org, { role: "admin" });
  ruth = await seedPerson(org);
  cole = await seedPerson(org);
  company = { id: fen("cmp"), name: "Santini Tiles" };
  await send(buildFennecCompanyEvent({ type: "fennec.company.created", orgId: org.id, id: fen("lev"), company, emittedAt: tick() }));
  spaceId = (await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.linkedRecordId, company.id))))[0]!.id;
});

describe("the client's owner in its space", () => {
  it("edits it, and never manages it, while they own the client, and nobody else gains anything", async () => {
    expect(await right(ruth)).toBe("read");
    await owned([ruth.email.toUpperCase()]);
    expect([await right(ruth), await right(cole)]).toEqual(["edit", "read"]);
    await owned([cole.email]);
    expect([await right(ruth), await right(cole)]).toEqual(["read", "edit"]);
    await owned([]);
    expect([await right(ruth), await right(cole)]).toEqual(["read", "read"]);
  });

  it("makes a deal's room in the client's space, with nobody asked", async () => {
    const dealId = fen("dl");
    const ask = { for: `deal:${dealId}`, fennecDeal: dealId, name: "Santini", spaceId };
    await expect(createRoomFor(db(), ruth, ask)).rejects.toThrow();
    await owned([ruth.email]);
    const id = await createRoomFor(db(), ruth, ask);
    expect((await db().select().from(rooms).where(eq(rooms.id, id)))[0]).toMatchObject({ spaceId, fennecDealId: dealId });
  });

  it("is not kept by an older message arriving late", async () => {
    const early = tick();
    await owned([]);
    await owned([ruth.email], { at: early });
    expect(await right(ruth)).toBe("read");
  });

  it("reaches nobody in another organisation, and no agent", async () => {
    const far = await seedPerson(await seedOrg());
    const agent = await seedPerson(org, { kind: "agent" });
    await owned([far.email, agent.email, "stranger@example.com"]);
    expect((await rows()).filter((r) => r.via)).toEqual([]);
    expect(await right(far)).toBeNull();
  });

  it("is there at once in a space made after Fennec said who owns the client", async () => {
    const next = fen("cmp");
    await owned([ruth.email], { companyId: next });
    const type = (await companyType(db(), org.id))!;
    const made = await createSpace(db(), boss, { name: "Later", type: type.key, visibility: "org", linkedRecordId: next });
    expect(await right(ruth, made.id)).toBe("edit");
  });

  it("waits for somebody named before their first sign-in", async () => {
    await owned([`new@${org.domain}`]);
    const made = await findOrCreateSsoUser(db(), { email: `new@${org.domain}`, name: "New", orgId: org.id });
    if ("refuse" in made) throw new Error("refused");
    await ensurePersonalSpace(db(), made);
    expect(await right({ id: made.id, organisationId: org.id, role: "member" })).toBe("edit");
  });
});

describe("it raises, and never opens", () => {
  it.each(["private", "admins"])("a space kept to fewer people (%s) opens to no owner, before or after, and narrowing it ends the right", async (kept) => {
    await owned([ruth.email]);
    await setSpaceVisibility(db(), boss, spaceId, kept);
    expect(await right(ruth)).toBeNull();
    await owned([ruth.email, cole.email]);
    expect([await right(ruth), await right(cole)]).toEqual([null, null]);
    expect((await rows()).filter((r) => r.via)).toEqual([]);
    await setSpaceVisibility(db(), boss, spaceId, "org");
    expect(await right(ruth)).toBe("edit");
  });
});

describe("a right a person gave", () => {
  it("is never changed, more or less than an owner's", async () => {
    await setMemberRight(db(), boss, spaceId, cole.id, "manage");
    await setMemberRight(db(), boss, spaceId, ruth.id, "read");
    const before = await rows();
    await owned([ruth.email, cole.email]);
    expect(await rows()).toEqual(before);
    await owned([]);
    expect(await rows()).toEqual(before);
  });

  it("takes over from Fennec's when a manager gives as much or more, and Fennec's is not lowered here", async () => {
    await owned([ruth.email, cole.email]);
    expect((await listMembers(db(), boss, spaceId))!.find((m) => m.id === ruth.id)).toMatchObject({ right: "edit", via: "fennec" });
    await expect(setMemberRight(db(), boss, spaceId, ruth.id, null)).rejects.toThrow(FOLLOWS_FENNEC);
    await expect(setMemberRight(db(), boss, spaceId, ruth.id, "read")).rejects.toThrow(FOLLOWS_FENNEC);
    await setMemberRight(db(), boss, spaceId, ruth.id, "manage");
    await setMemberRight(db(), boss, spaceId, cole.id, "edit");
    await owned([]);
    expect([await right(ruth), await right(cole)]).toEqual(["manage", "edit"]);
  });

  it("taken back, leaves an owner what Fennec gives them and nobody else anything", async () => {
    await setMemberRight(db(), boss, spaceId, ruth.id, "manage");
    await setMemberRight(db(), boss, spaceId, cole.id, "manage");
    await owned([ruth.email]);
    expect(await setMemberRight(db(), boss, spaceId, ruth.id, null)).toEqual({ stillEdits: true });
    expect(await setMemberRight(db(), boss, spaceId, cole.id, null)).toEqual({ stillEdits: false });
    expect([await right(ruth), await right(cole)]).toEqual(["edit", "read"]);
  });

  it("can be taken by a manager once Fennec is disconnected, and does not come back by itself", async () => {
    await owned([ruth.email, cole.email]);
    paired.on = false;
    expect(await setMemberRight(db(), boss, spaceId, ruth.id, null)).toEqual({ stillEdits: false });
    await setMemberRight(db(), boss, spaceId, cole.id, "read");
    await setMemberRight(db(), boss, spaceId, cole.id, null);
    expect([await right(ruth), await right(cole)]).toEqual(["read", "read"]);
    expect((await rows()).filter((r) => r.via)).toEqual([]);
  });
});

describe("the right goes", () => {
  beforeEach(() => owned([ruth.email]));

  it("when the company is merged away in Fennec", async () => {
    await send(buildFennecCompanyMerged({ orgId: org.id, id: fen("lev"), company, into: { id: fen("cmp"), name: "Other" }, emittedAt: tick() }));
    expect(await right(ruth)).toBe("read");
  });

  it("when a manager unlinks the space, and comes back with the link", async () => {
    await setSpaceRecord(db(), boss, spaceId, null);
    expect(await right(ruth)).toBe("read");
    await setSpaceRecord(db(), boss, spaceId, company.id);
    expect(await right(ruth)).toBe("edit");
  });

  it("when the space's type is deleted and its link with it", async () => {
    const type = (await companyType(db(), org.id))!;
    const other = (await listSpaceTypes(db(), org.id)).find((t) => !t.link)!;
    expect(await moveSpacesAndDeleteType(db(), boss, type.key, other.key)).toMatchObject({ unlinked: 1 });
    expect(await right(ruth)).toBe("read");
    expect((await rows()).filter((r) => r.via)).toEqual([]);
  });

  it("when the person is switched off here, and comes back with them", async () => {
    await setActive(db(), boss, ruth.id, false);
    expect((await rows()).filter((r) => r.via)).toEqual([]);
    await setActive(db(), boss, ruth.id, true);
    expect(await right(ruth)).toBe("edit");
  });

  it("while the space is deleted, whatever Fennec says then, and is right again after a restore", async () => {
    await deleteSpace(db(), boss, spaceId, company.name);
    await owned([cole.email]);
    expect([await right(ruth), await right(cole)]).toEqual([null, null]);
    await restoreDeletedSpace(db(), boss, spaceId);
    expect([await right(ruth), await right(cole)]).toEqual(["read", "edit"]);
  });
});

it("a company ending, a space narrowed and a new owner said at the same moment all go through, and agree", async () => {
  for (let i = 0; i < 8; i++) {
    const c = { id: fen("cmp"), name: `Client ${i}` };
    await send(buildFennecCompanyEvent({ type: "fennec.company.created", orgId: org.id, id: fen("lev"), company: c, emittedAt: tick() }));
    const [space] = await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.linkedRecordId, c.id)));
    await owned([ruth.email], { companyId: c.id });
    await Promise.all([
      send(buildFennecCompanyEvent({ type: "fennec.company.deleted", orgId: org.id, id: fen("lev"), company: c, emittedAt: tick() })),
      owned([cole.email], { companyId: c.id }),
      setSpaceVisibility(db(), boss, spaceId, i % 2 ? "org" : "private"),
      owned([ruth.email]),
    ]);
    expect([await right(ruth, space!.id), await right(cole, space!.id)]).toEqual(["read", "read"]);
    expect(await right(ruth)).toBe(i % 2 ? "edit" : null);
  }
});

describe("beside another version", () => {
  it("with a Fennec that says nothing of owners, no right appears and none given by hand is touched", async () => {
    await setMemberRight(db(), boss, spaceId, cole.id, "edit");
    const before = await rows();
    await setSpaceVisibility(db(), boss, spaceId, "private");
    await setSpaceVisibility(db(), boss, spaceId, "org");
    await setSpaceRecord(db(), boss, spaceId, null);
    await setSpaceRecord(db(), boss, spaceId, company.id);
    expect(await rows()).toEqual(before);
    expect(await db().select().from(fennecAccounts).where(eq(fennecAccounts.organisationId, org.id))).toEqual([]);
  });

  it("a message this Library does not know is refused by a code, which is what an older one answers to this", async () => {
    expect(await receiveFennec(db(), { v: 1, source: "fennec", orgId: org.id, id: fen("lev"), emittedAt: tick().toISOString(), type: "fennec.something.newer" })).toEqual({ ok: false, status: 400, error: "invalid_body" });
  });
});

it("is left out of an export, where it would come back as one given by hand", async () => {
  await owned([ruth.email]);
  await setMemberRight(db(), boss, spaceId, cole.id, "read");
  const started = await startExport({ viewer: boss, scope: { kind: "space", spaceId } }, { store: {} as never });
  if (!started.ok) throw new Error(started.message);
  const chunks: Buffer[] = [];
  for await (const c of started.stream) chunks.push(c as Buffer);
  const text = gunzipSync(Buffer.concat(chunks)).toString("utf8");
  expect(text).toContain(cole.id);
  expect(text).not.toContain(ruth.id);
});
