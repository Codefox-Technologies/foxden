import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { answers } from "@codefox/shared/suite/door.ts";
import { workDelivered, workOfCompany } from "@codefox/shared/suite/sechura-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { newId } from "@/common/ids";

const SECRET = "fennec-sechura-secret-0123456789abcdef01";
process.env.APP_ORIGIN = "https://crm.test.invalid";
process.env.SECHURA_ORIGIN = "https://work.test.invalid";
process.env.SECHURA_FENNEC_SECRET = SECRET;
// Admin connected, so a win is told to the suite; no delivery app, whose own steps a win would wait for.
process.env.ADMIN_ORIGIN = "https://admin.test.invalid";
process.env.CODEFOX_AUTH_FEED_SECRET = "fennec-feed-secret-0123456789abcdef0123";
delete process.env.PULSE_HANDOFF_URL;
delete process.env.PULSE_HANDOFF_SECRET;

// The test install has no sign-in provider; every case but the last is one that does.
const door = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/modules/auth/onboarding", async (real) => ({ ...(await real<typeof import("@/modules/auth/onboarding")>()), passwordIsTheDoor: door }));

describe("Fennec and Sechura", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let service: typeof import("@/modules/integrations/sechura/service");
  let work: typeof import("@/modules/integrations/sechura/work");
  const stamp = Date.now().toString(36);
  const user = { id: newId("usr"), email: `tom-${stamp}@larkmoor.test` };
  const gone = { id: newId("usr"), email: `left-${stamp}@larkmoor.test` };
  const freight = { id: newId("cmp"), name: `Larkmoor ${stamp} Freight` };
  const air = { id: newId("cmp"), name: `Larkmoor ${stamp} Air` };
  const priya = newId("cnt");
  let calls: unknown[] = [];

  const sechura = (answer: () => Response | Promise<Response>) => {
    calls = [];
    vi.stubGlobal("fetch", standInDoor("sechura", SECRET, [answers(workOfCompany, (ask) => (calls.push(ask), answer() as never))]));
  };
  const record = (id: string, url: string) => ({ id, title: "Onboard the Leeds depot", board: "Client projects", stage: "In progress", people: ["Tom Becker"], due: "2026-12-24", url });

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    service = await import("@/modules/integrations/sechura/service");
    work = await import("@/modules/integrations/sechura/work");
    await db.insert(schema.users).values([
      { id: user.id, email: user.email, name: "Tom Becker", role: "member" },
      { id: gone.id, email: gone.email, name: "Left Already", role: "member", disabledAt: new Date() },
    ]);
    await db.insert(schema.companies).values([
      { id: freight.id, name: freight.name, website: "larkmoor.example", location: "Leeds" },
      { id: air.id, name: air.name },
    ]);
    await db.insert(schema.contacts).values([
      { id: priya, companyId: freight.id, firstName: "Priya", lastName: "Anand", email: `Priya-${stamp}@larkmoor.example`, normalizedEmail: `priya-${stamp}@larkmoor.example` },
      { id: newId("cnt"), companyId: freight.id, firstName: "No", lastName: "Address" },
      { id: newId("cnt"), companyId: freight.id, firstName: "Old", lastName: "Hand", email: `old-${stamp}@larkmoor.example`, normalizedEmail: `old-${stamp}@larkmoor.example`, archivedAt: new Date() },
      { id: newId("cnt"), companyId: air.id, firstName: "Else", lastName: "Where", email: `else-${stamp}@larkmoor.example`, normalizedEmail: `else-${stamp}@larkmoor.example` },
    ]);
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    await sql.end();
  });

  it("answers its companies and their people to somebody with an account here", async () => {
    const viewerEmail = user.email;
    expect(await service.findCompaniesForSechura(db, { q: `larkmoor ${stamp}`, viewerEmail })).toMatchObject({ state: "found", companies: [{ id: air.id }, { id: freight.id, url: `https://crm.test.invalid/companies/${freight.id}` }] });
    // Live contacts of this company who have an address: not the archived one, not the one without, not
    // another company's.
    expect(await service.companyForSechura(db, { companyId: freight.id, viewerEmail, people: true })).toMatchObject({
      state: "found", company: { name: freight.name }, people: [{ contactId: priya, name: "Priya Anand", email: `priya-${stamp}@larkmoor.example` }], more: false,
    });
    expect(await service.companyForSechura(db, { companyId: freight.id, viewerEmail, people: false })).toMatchObject({ state: "found", people: [] });
    expect(await service.companyForSechura(db, { companyId: `cmp_gone_${stamp}`, viewerEmail, people: true })).toEqual({ state: "gone" });
  });

  it("answers nothing to somebody with no account here, or one switched off, whether or not the company exists", async () => {
    for (const viewerEmail of [`stranger-${stamp}@larkmoor.test`, gone.email]) {
      expect(await service.findCompaniesForSechura(db, { q: `larkmoor ${stamp}`, viewerEmail })).toEqual({ state: "no_access" });
      for (const companyId of [freight.id, `cmp_gone_${stamp}`]) {
        expect(await service.companyForSechura(db, { companyId, viewerEmail, people: true })).toEqual({ state: "no_access" });
      }
    }
  });

  it("asks Sechura for the work as the person at the screen, and keeps only links into Sechura", async () => {
    const mine = record("rec_1", "https://work.test.invalid/records/rec_1");
    sechura(() => Response.json({ state: "linked", account: "Larkmoor", records: [mine, record("rec_2", "https://elsewhere.test.invalid/records/rec_2")], more: 3 }));
    expect(await work.workOf(db, { companyId: freight.id, userId: user.id })).toEqual({ state: "linked", account: "Larkmoor", records: [mine], more: 4 });
    expect(calls).toEqual([{ companyId: freight.id, viewerEmail: user.email }]);
  });

  it("a company that is no client there and a person with no place there read the same: nothing", async () => {
    for (const state of ["unlinked", "no_access"]) {
      sechura(() => Response.json({ state }));
      expect(await work.workOf(db, { companyId: freight.id, userId: user.id })).toEqual({ state: "none" });
    }
  });

  it("an answer past its limits is no answer: too many records, or a title no screen could hold", async () => {
    const record = { id: "00000000-0000-4000-8000-000000000001", title: "Fit the racking", board: null, stage: null, people: [], due: null, url: "https://work.test.invalid/records/1" };
    for (const records of [Array.from({ length: 1_000 }, () => record), [{ ...record, title: "x".repeat(100_000) }]]) {
      sechura(() => Response.json({ state: "linked", account: "Larkmoor", records, more: 0 }));
      expect(await work.workOf(db, { companyId: freight.id, userId: user.id })).toEqual({ state: "silent" });
    }
  });

  it("says what was finished for a client since the win, and nothing where Sechura says nothing", async () => {
    const since = new Date("2026-02-01T00:00:00Z");
    const ask = () => work.deliveredSince(db, { companyId: freight.id, userId: user.id, since });
    const asked: unknown[] = [];
    let answer: unknown;
    vi.stubGlobal("fetch", standInDoor("sechura", SECRET, [answers(workDelivered, (q) => (asked.push(q), answer as never))]));
    const ours = { id: "0190a0a0-0000-7000-8000-000000000001", title: "Doors", at: "2026-07-01T10:00:00.000Z", url: "https://work.test.invalid/records/1" };
    answer = { state: "linked", finished: 9, open: 2, late: 1, latest: [ours, { ...ours, url: "https://elsewhere.test.invalid/records/2" }] };
    expect(await ask()).toEqual({ state: "linked", finished: 9, open: 2, late: 1, latest: [ours] });
    expect(asked).toEqual([{ companyId: freight.id, viewerEmail: user.email, since: "2026-02-01T00:00:00.000Z" }]);
    for (const state of ["unlinked", "no_access"]) { answer = { state }; expect(await ask()).toEqual({ state: "none" }); }
    answer = new Response("down", { status: 502 });
    expect(await ask()).toEqual({ state: "silent" });
    // One from before it was asked this.
    vi.stubGlobal("fetch", standInDoor("sechura", SECRET, []));
    expect(await ask()).toEqual({ state: "silent" });
  });

  it("never asks for somebody who has left", async () => {
    sechura(() => Response.json({ state: "unlinked" }));
    expect(await work.workOf(db, { companyId: freight.id, userId: gone.id })).toEqual({ state: "none" });
    expect(calls).toEqual([]);
  });

  it("says who and what of a deal only once it is won, and tells the suite of a win once, from open or lost", async () => {
    const { moveDealStage } = await import("@/modules/deals/service");
    const slug = stamp.toLowerCase();
    const ids = { brand: newId("brd"), pipeline: newId("pip"), open: newId("stg"), won: newId("stg"), lost: newId("stg"), deal: newId("dl") };
    await db.insert(schema.brands).values({ id: ids.brand, name: "Larkmoor", slug: `b-${slug}` });
    await db.insert(schema.pipelines).values({ id: ids.pipeline, brandId: ids.brand, name: "Sales", slug: `p-${slug}` });
    await db.insert(schema.pipelineStages).values([
      { id: ids.open, pipelineId: ids.pipeline, name: "Open", slug: "open", position: 0 },
      { id: ids.won, pipelineId: ids.pipeline, name: "Won", slug: "won", position: 1, isWon: true },
      { id: ids.lost, pipelineId: ids.pipeline, name: "Lost", slug: "lost", position: 2, isLost: true },
    ]);
    await db.insert(schema.deals).values({ id: ids.deal, title: "Leeds depot", pipelineId: ids.pipeline, stageId: ids.open, contactId: priya, companyId: freight.id, ownerId: user.id, valueCentimes: 3_040_000n, currency: "GBP", agreedStartAt: new Date() });
    const move = async (toStageId: string, extra: object = {}) => expect(await db.transaction((tx) => moveDealStage(tx, { dealId: ids.deal, toStageId, actorUserId: user.id, ...extra }))).toEqual({ ok: true });
    const wins = async () => (await db.select().from(schema.suiteEventOutbox)).map((r) => r.event).filter((e) => e.type === "fennec.deal.won" && e.subject.dealId === ids.deal);

    expect(await service.dealForSechura(db, ids.deal)).toEqual({ state: "open" });
    await move(ids.lost);
    expect(await service.dealForSechura(db, ids.deal)).toEqual({ state: "lost" });
    await move(ids.open);
    expect(await wins()).toEqual([]);

    await move(ids.won);
    const won = { state: "won", title: "Leeds depot", company: { id: freight.id, name: freight.name, url: `https://crm.test.invalid/companies/${freight.id}` }, value: 3_040_000, currency: "GBP", ownerEmail: user.email };
    expect(await service.dealForSechura(db, ids.deal)).toEqual(won);
    // Ids and the amount, and nobody's name.
    const said = expect.objectContaining({ subject: { dealId: ids.deal, companyId: freight.id }, data: { value: 3_040_000, currency: "GBP" } });
    expect(await wins()).toEqual([said]);
    await move(ids.open);
    expect(await wins()).toHaveLength(1);
    await move(ids.won);
    expect(await wins()).toEqual([said, said]);
    await move(ids.open);
    await move(ids.won, { quiet: true, at: new Date("2025-01-01") });
    expect(await wins()).toHaveLength(2);

    // An owner who has left is not named.
    await db.update(schema.deals).set({ ownerId: gone.id }).where(eq(schema.deals.id, ids.deal));
    expect(await service.dealForSechura(db, ids.deal)).toEqual({ ...won, ownerEmail: null });
    expect(await service.dealForSechura(db, `dl_gone_${stamp}`)).toEqual({ state: "gone" });
  });

  it("asks for nobody where a password is the only door: an invitation link there opens an account at any address", async () => {
    sechura(() => Response.json({ state: "linked", account: "Larkmoor", records: [], more: 0 }));
    door.mockReturnValue(true);
    expect(await work.workOf(db, { companyId: freight.id, userId: user.id })).toEqual({ state: "off" });
    expect(calls).toEqual([]);
    door.mockReturnValue(false);
  });
});
