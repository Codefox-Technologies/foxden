import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { conversationsOfPeople } from "@codefox/shared/suite/app-messages.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { eq } from "drizzle-orm";
import { newId } from "@/common/ids";

const SECRET = "culpeo-fennec-integration-secret-0123456789abcdef";
process.env.APP_ORIGIN = "https://crm.test.invalid";
process.env.CULPEO_FENNEC_SECRET = SECRET;
process.env.COMMUNICATIONS_ORIGIN = "https://agent.test.invalid";
process.env.CAPE_ORIGIN = "https://calls.test.invalid";
process.env.CAPE_FENNEC_SECRET = "cape-fennec-integration-secret-0123456789abcdef";

// The pair's secret, taken away for one test: the environment is read once per process.
const pair = vi.hoisted(() => ({ on: true }));
vi.mock("@/config/env", async (original) => {
  const real = await original<typeof import("@/config/env")>();
  return { ...real, env: () => ({ ...real.env(), CULPEO_FENNEC_SECRET: pair.on ? real.env().CULPEO_FENNEC_SECRET : undefined }) };
});

type Sent = { reader: string; emails: string[] };

describe("support conversations on Fennec's records", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let m: typeof import("@/modules/integrations/culpeo/support");

  const stamp = Date.now().toString(36);
  const address = (who: string) => `${who}-${stamp}@acme.test`;
  const companyId = newId("cmp");
  const reader = newId("usr");
  const off = newId("usr");
  const jane = newId("cnt");
  const sam = newId("cnt");
  const noAddress = newId("cnt");
  const gone = newId("cnt");

  let sent: Sent[] = [];
  const culpeo = (reply: () => Response | Promise<Response>) => {
    sent = [];
    return standInDoor("communications", SECRET, [answers(conversationsOfPeople, (ask) => {
      sent.push(ask);
      return reply() as never;
    })]);
  };
  const conversation = (over: Record<string, unknown> = {}) => ({
    id: crypto.randomUUID(), email: address("jane"), emailVerified: false, subject: "Do you ship to Durban?", status: "open", inbox: "General",
    lastActivityAt: "2026-12-18T15:42:10.000Z", assignee: "Thandi", agent: false, url: "https://agent.test.invalid/inbox?conversation=1", ...over,
  });
  const answer = (conversations: unknown[], over: Record<string, unknown> = {}) => () =>
    Response.json({ conversations, open: conversations.length, more: 0, ...over });

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    m = await import("@/modules/integrations/culpeo/support");
    await db.insert(schema.users).values([
      { id: reader, email: address("reader"), name: "Reader", role: "member" },
      { id: off, email: address("off"), name: "Off", role: "member", disabledAt: new Date() },
    ]);
    await db.insert(schema.companies).values({ id: companyId, name: `Acme ${stamp}` });
    await db.insert(schema.contacts).values([
      { id: jane, firstName: "Jane", lastName: "Mokoena", email: address("jane"), normalizedEmail: address("jane"), companyId },
      { id: sam, firstName: "Sam", lastName: "Dube", email: address("sam"), normalizedEmail: address("sam"), companyId },
      { id: noAddress, firstName: "No", lastName: "Address", companyId },
      { id: gone, firstName: "Gone", lastName: "Away", email: address("gone"), normalizedEmail: address("gone"), companyId, archivedAt: new Date() },
    ]);
  });
  beforeEach(() => {
    pair.on = true;
    process.env.COMMUNICATIONS_ORIGIN = "https://agent.test.invalid";
  });
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("is off, and asks nothing, while this Fennec is not linked to Culpeo or does not know its address", async () => {
    const fetchImpl = culpeo(answer([conversation()]));
    pair.on = false;
    expect(await m.contactSupport(db, jane, reader, { fetchImpl })).toEqual({ state: "off" });
    expect(await m.companySupport(db, companyId, reader, { fetchImpl })).toEqual({ state: "off" });
    pair.on = true;
    delete process.env.COMMUNICATIONS_ORIGIN;
    expect(await m.contactSupport(db, jane, reader, { fetchImpl })).toEqual({ state: "off" });
    expect(sent).toEqual([]);
  });

  it("asks Culpeo by the person's address, and says whose each conversation is", async () => {
    const one = conversation();
    const view = await m.contactSupport(db, jane, reader, { fetchImpl: culpeo(answer([one])) });
    expect(sent).toEqual([{ reader: address("reader"), emails: [address("jane")] }]);
    expect(view).toEqual({ state: "answered", conversations: [{ ...one, person: { contactId: jane, name: "Jane Mokoena" } }], open: 1, more: 0 });
  });

  it("asks nothing for a person with no address, or one who is archived", async () => {
    const fetchImpl = culpeo(answer([conversation()]));
    expect(await m.contactSupport(db, noAddress, reader, { fetchImpl })).toEqual({ state: "answered", conversations: [], open: 0, more: 0 });
    expect(await m.contactSupport(db, gone, reader, { fetchImpl })).toEqual({ state: "answered", conversations: [], open: 0, more: 0 });
    expect(sent).toEqual([]);
  });

  it("asks for a company by its live people's addresses, in one ask", async () => {
    const janes = conversation();
    const sams = conversation({ email: address("sam"), status: "resolved", assignee: null, agent: true });
    const view = await m.companySupport(db, companyId, reader, { fetchImpl: culpeo(answer([janes, sams], { open: 1 })) });
    expect(sent.map((s) => [...s.emails].sort())).toEqual([[address("jane"), address("sam")].sort()]);
    expect(view).toEqual({
      state: "answered",
      conversations: [{ ...janes, person: { contactId: jane, name: "Jane Mokoena" } }, { ...sams, person: { contactId: sam, name: "Sam Dube" } }],
      open: 1,
      more: 0,
    });
  });

  it("asks how many they started since the win, and does without it from an older Culpeo", async () => {
    const since = new Date("2026-02-01T00:00:00Z");
    const view = await m.companySupport(db, companyId, reader, { since, fetchImpl: culpeo(answer([], { open: 0, started: 14 })) });
    expect(sent.map((s) => (s as { since?: string }).since)).toEqual(["2026-02-01T00:00:00.000Z"]);
    expect(view).toEqual({ state: "answered", conversations: [], open: 0, more: 0, started: 14 });
    expect(await m.companySupport(db, companyId, reader, { since, fetchImpl: culpeo(answer([])) })).toEqual({ state: "answered", conversations: [], open: 0, more: 0 });
  });

  it("asks nothing for somebody switched off here", async () => {
    expect(await m.contactSupport(db, jane, off, { fetchImpl: culpeo(answer([conversation()])) })).toEqual({ state: "silent" });
    expect(sent).toEqual([]);
  });

  it("is silent when Culpeo refuses, is down or answers something else", async () => {
    for (const reply of [() => new Response("{}", { status: 503 }), () => { throw new Error("connect ECONNREFUSED"); }, () => Response.json({ conversations: "no" })]) {
      expect(await m.contactSupport(db, jane, reader, { fetchImpl: culpeo(reply) })).toEqual({ state: "silent" });
    }
  });

  it("tells Culpeo of the last call only for a support person who may open Fennec", async () => {
    const { findPeopleForCulpeo } = await import("@/modules/integrations/culpeo/service");
    await db.insert(schema.calls).values({ id: newId("call"), contactId: jane, provider: "cape", providerCallId: `int_${stamp}`, direction: "inbound", startedAt: new Date("2026-12-18T15:42:10.000Z") });
    const ask = async (who?: string) => (await findPeopleForCulpeo(db, address("jane"), { reader: who }))[0]!;
    expect((await ask(address("reader"))).lastCall).toEqual({ at: "2026-12-18T15:42:10.000Z", url: `https://calls.test.invalid/calls/int_${stamp}` });
    for (const who of [undefined, address("off"), "agent@elsewhere.test"]) {
      const match = await ask(who);
      expect(match.name).toBe("Jane Mokoena");
      expect(match).not.toHaveProperty("lastCall");
      expect(match).not.toHaveProperty("lastMeeting");
    }
  });

  it("names who owns the person only when that is what was asked, and never an owner who may no longer open Fennec", async () => {
    const { findPeopleForCulpeo } = await import("@/modules/integrations/culpeo/service");
    const [stage] = await db.select().from(schema.pipelineStages).limit(1);
    const own = (ownerId: string) => db.insert(schema.deals).values({ id: newId("dl"), title: "Racking", contactId: sam, companyId, ownerId, pipelineId: stage!.pipelineId, stageId: stage!.id });
    const ask = async (owner?: true) => (await findPeopleForCulpeo(db, address("sam"), { owner }))[0]!;
    expect((await ask(true)).ownerEmail).toBeNull();
    await own(reader);
    expect((await ask(true)).ownerEmail).toBe(address("reader"));
    expect(await ask()).not.toHaveProperty("ownerEmail");
    await db.update(schema.deals).set({ ownerId: off }).where(eq(schema.deals.contactId, sam));
    expect((await ask(true)).ownerEmail).toBeNull();
  });

  it("draws no link that leads anywhere but the Culpeo it is linked to", async () => {
    const view = await m.contactSupport(db, jane, reader, { fetchImpl: culpeo(answer([conversation({ url: "https://evil.test.invalid/inbox?conversation=1" })])) });
    expect(view).toMatchObject({ state: "answered", conversations: [{ url: null }] });
  });
});
