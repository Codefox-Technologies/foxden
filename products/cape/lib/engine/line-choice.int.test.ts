import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Line by destination, red-first against production's own shape: a US line (the oldest, "Codefox") and a
 * South African one set as Settings → Calling's default line so SA calls cost about USD 0.05 a minute — and with it every
 * other dial too, so a UK mobile went out from South Africa at USD 0.473 a minute where the US line pays 0.0305. On the
 * Twilio test world (`lib/test/calls.ts`: its ZA line, the test rates of `lib/test/db.ts`), with Twilio's UK list as 0081
 * keeps it — one entry for the mobile range from anywhere, one for calls from a +1 number.
 */
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { createSession } = await import("@/lib/auth/session");
const { callFixture, centreZone } = await import("@/lib/test/calls");
const { knownCustomers } = await import("@/lib/test/outbound");
const { configureOutbound, dialDecision, dialLine } = await import("@/lib/engine/outbound");
const { readCalling } = await import("@/lib/admin/calling");
const basisRoute = await import("@/app/api/agent/dial-basis/route");

const T = "tnt_calls";
const SA = "num_calls", US = "num_us";
const SA_E164 = "+27100000001", US_E164 = "+15705550164";
const UK_MOBILE = "+447400123456", ZA_MOBILE = "+27821234567", FR_MOBILE = "+33612345678";

/** Twilio's UK mobile range, as 0081 keeps it: USD 0.473 from anywhere, 0.0305 from a +1 number. */
async function ukPriceList() {
  await sql`INSERT INTO call_rate_prefixes (driver, country, destination_prefix, origination, usd_per_min, friendly_name, source) VALUES
    ('twilio', 'GB', '44', '{}', 0.0141, 'Programmable Outbound Minute - United Kingdom', 'test'),
    ('twilio', 'GB', '447', '{}', 0.473, 'Programmable Outbound Minute - United Kingdom - Mobile', 'test'),
    ('twilio', 'GB', '447', '{1}', 0.0305, 'Programmable Outbound Minute - United Kingdom - Mobile - From US', 'test')`;
}

let f: Awaited<ReturnType<typeof callFixture>>;
beforeEach(async () => {
  f = await callFixture();
  // The US line is the oldest, as on production; the SA line (the fixture's) is Settings → Calling's default.
  await db.insert(schema.numbers).values({ id: US, e164: US_E164, tenantId: T, clientId: "cli_calls", label: "Codefox", createdAt: new Date(Date.now() - 60_000) });
  await db.insert(schema.outboundSettings).values({ tenantId: T, countries: ["ZA", "GB", "FR"], defaultNumberId: SA,
    purposes: { agent: ["reply", "service"], lead: ["reply", "service"] } });
  await ukPriceList();
  auth.token = undefined;
}, 30_000);

const chosen = async (to: string | null, fromNumberId: string | null = null) => {
  const line = await dialLine(db, T, fromNumberId, to);
  return line ? [line.id, line.reason] : null;
};

describe("the line a dial goes out on, from what is stored", () => {
  it("a UK mobile goes out on the US line (USD 0.0305 a minute), not the SA default (0.473); a South African number on the SA line", async () => {
    expect(await chosen(UK_MOBILE)).toEqual([US, "cheapest"]);
    expect(await chosen("082 123 4567")).toEqual([SA, "local"]);
    expect(await chosen("+1 212 555 0100")).toEqual([US, "local"]);
  });

  it("no stored price for the country: Settings → Calling's default line, else the oldest — nothing is looked up", async () => {
    expect(await chosen(FR_MOBILE)).toEqual([SA, "fallback"]);
    await sql`UPDATE outbound_settings SET default_number_id = NULL`;
    expect(await chosen(FR_MOBILE)).toEqual([US, "fallback"]);
    await sql`DELETE FROM call_rate_prefixes`;
    expect(await chosen(UK_MOBILE)).toEqual([US, "fallback"]);
  });

  it("a tie at the lowest price: the default line if it is one of them, else the oldest", async () => {
    await sql`DELETE FROM call_rate_prefixes WHERE origination <> '{}'`;
    expect(await chosen(UK_MOBILE)).toEqual([SA, "cheapest"]);
    await sql`UPDATE outbound_settings SET default_number_id = NULL`;
    expect(await chosen(UK_MOBILE)).toEqual([US, "cheapest"]);
  });

  it("a line no stored entry applies to is unknown, not cheap: it is never chosen over a priced one", async () => {
    // Only the +1 entry is left: the SA line has no price to a UK mobile at all, and the US line has 0.0305.
    await sql`DELETE FROM call_rate_prefixes WHERE origination = '{}'`;
    await sql`UPDATE call_rate_prefixes SET origination = '{27}', usd_per_min = 0.5`;
    await sql`UPDATE outbound_settings SET default_number_id = ${US}`;
    expect(await chosen(UK_MOBILE)).toEqual([SA, "cheapest"]);
  });

  it("a line chosen always wins; one not the tenant's, or on another driver, is no line", async () => {
    expect(await chosen(UK_MOBILE, SA)).toEqual([SA, "chosen"]);
    expect(await chosen("082 123 4567", US)).toEqual([US, "chosen"]);
    await db.insert(schema.tenants).values({ id: "tnt_other", name: "Other" });
    await db.insert(schema.clients).values({ id: "cli_far", tenantId: "tnt_other", name: "Far" });
    await db.insert(schema.numbers).values({ id: "num_far", e164: "+442071234567", tenantId: "tnt_other", clientId: "cli_far", label: "Far" });
    expect(await chosen(UK_MOBILE, "num_far")).toBeNull();
    await db.insert(schema.numbers).values({ id: "num_tx", e164: "+14125550123", tenantId: T, clientId: "cli_calls", label: "Telnyx", driver: "telnyx" });
    expect(await chosen(UK_MOBILE, "num_tx")).toBeNull();
  });

  it("the call's client never changes: another client's UK line is not a candidate, however local", async () => {
    await db.insert(schema.clients).values({ id: "cli_b", tenantId: T, name: "Another client" });
    await db.insert(schema.numbers).values({ id: "num_uk_b", e164: "+442071234567", tenantId: T, clientId: "cli_b", label: "B's UK line" });
    expect(await chosen(UK_MOBILE)).toEqual([US, "cheapest"]);
  });
});

describe("the dial goes out on that line, and sets aside that line's price", () => {
  beforeEach(async () => {
    await centreZone(T, "Africa/Johannesburg");
    await knownCustomers(T, "cli_calls", [UK_MOBILE, ZA_MOBILE]);
    // The callee's-hours rule reads the real clock (a UK evening refuses the call): the UK mobile is the harness's
    // self-dial number here, which lifts that rule and nothing about the line or its price.
    configureOutbound({ on: true, selfDialE164: UK_MOBILE, assumeDriver: true });
  });
  afterEach(() => configureOutbound({ on: false, selfDialE164: null }));
  const spendOf = async (attemptId: string) => (await sql<{ quote: { origin: string; lines: Array<{ charge: string; usdPerMin: number; note?: string }> } }[]>`
    SELECT quote FROM reservations WHERE class = 'spend' AND attempt_id = ${attemptId}`)[0].quote;
  const termination = (q: Awaited<ReturnType<typeof spendOf>>) => q.lines.find(l => l.charge === "termination")!;
  async function dial(email: string, to: string, fromNumberId?: string) {
    const a = await f.agent(email);
    const result = await dialDecision(f.worker.engine, { ...a, to, purpose: "service", source: "dialpad", ...(fromNumberId ? { fromNumberId } : {}) });
    if (result.status !== "dialling") throw new Error(`refused: ${result.reason}:${result.detail ?? ""}`);
    const [attempt] = await db.select().from(schema.outboundAttempts).where(eq(schema.outboundAttempts.id, result.attemptId));
    return { a, result, attempt, quote: await spendOf(result.attemptId) };
  }

  it("a UK mobile with no line chosen: placed from the US number, its reservation at the US line's 0.0305 — the line, the quote and the originate agree", async () => {
    const { a, result, attempt, quote } = await dial("ann@example.com", UK_MOBILE);
    expect(attempt.fromNumberId).toBe(US);
    expect(result.line).toEqual({ label: "Codefox", e164: US_E164 });
    expect(quote.origin).toBe("*");
    expect(termination(quote)).toMatchObject({ usdPerMin: 0.0305, note: "United Kingdom - Mobile - From US (+447)" });
    // Her join commits the customer's originate: from the US number, to the UK mobile.
    const joined = await f.connect(result.joinToken, a.agentSessionId, "CA" + "a".repeat(32));
    if (joined.status !== "planned") throw new Error(`join refused: ${joined.reason}`);
    await f.conferenceEvent({ FriendlyName: joined.plan.mediaSessionId, CallSid: "CA" + "a".repeat(32), ParticipantLabel: joined.plan.legId,
      StatusCallbackEvent: "participant-join" });
    const originates = (await db.select().from(schema.commands)).filter(c => c.desiredEffect.kind === "participant.originate");
    expect(originates.map(c => [c.desiredEffect.from, c.desiredEffect.to])).toEqual([[US_E164, UK_MOBILE]]);
  });

  it("a South African mobile goes out on the SA line, priced as local; a line she chose wins, and is what is priced", async () => {
    const za = await dial("ann@example.com", "082 123 4567");
    expect(za.attempt.fromNumberId).toBe(SA);
    expect(za.quote.origin).toBe("local");
    const pinned = await dial("bea@example.com", UK_MOBILE, SA);
    expect(pinned.attempt.fromNumberId).toBe(SA);
    expect(termination(pinned.quote)).toMatchObject({ usdPerMin: 0.473, note: "United Kingdom - Mobile (+447)" });
  });
});

describe("what the screens are told before anything is dialled", () => {
  it("the dial pad's read names the line a typed number goes out on, and why; a line she chose is that line", async () => {
    const a = await f.agent("ann@example.com");
    auth.token = (await createSession(db, a.userId, {})).token;
    const base = env().BASE_URL.replace(/\/$/, "");
    const read = async (to: string, fromNumberId?: string) => (await basisRoute.GET(new Request(`${base}/api/agent/dial-basis?${new URLSearchParams({
      agentSessionId: a.agentSessionId, generation: String(a.generation), to, ...(fromNumberId ? { fromNumberId } : {}) })}`))).json();
    expect(await read("+44 7400 123456")).toMatchObject({ recentContact: false, line: { id: US, label: "Codefox", number: "+1 570 555 0164", reason: "cheapest" } });
    expect(await read("082 123 4567")).toMatchObject({ line: { id: SA, reason: "local" } });
    expect(await read("+44 7400 123456", SA)).toMatchObject({ line: { id: SA, reason: "chosen" } });
  });

  it("Settings → Calling's typical call to each country is from the line it would actually go out on, at that line's price", async () => {
    const { budget } = await readCalling(T);
    expect(budget.examples.map(e => [e.country, e.line, e.lineReason, e.origin, e.terminationUsdPerMin])).toEqual([
      ["ZA", SA, "local", "local", 0.05], ["GB", US, "cheapest", "*", 0.0305], ["FR", SA, "fallback", "*", 0.05]]);
    expect(budget.examples[1].label).toBe("A mobile in United Kingdom, from Codefox (+1 570 555 0164), the lowest known price from your lines");
  });
});
