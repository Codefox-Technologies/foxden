import { beforeEach, describe, expect, it } from "vitest";

import { db, sql } from "@/lib/db/client";
import { admissions, instructionTokens, interactions, legs, mediaSessions } from "@/lib/db/schema/engine";
import { adapterBindings } from "@/lib/db/schema/observations";
import { operations } from "@/lib/db/schema/executor";
import { tenants, clients } from "@/lib/db/schema/scope";
import { hasPrefix } from "@/lib/ids";
import { resetDb } from "@/lib/test/db";
import type { DriverId } from "@/lib/driver/types";
import { isSameBoundCall, mintInstructionToken, spendInstructionToken } from "./instruction";

const PLAN = { kind: "inbound-dial-action", verb: "dial-conference", mediaSessionId: "med_x" };

function mint(over: Partial<Parameters<typeof mintInstructionToken>[0]> = {}) {
  return mintInstructionToken({
    interactionId: "int_token", mediaSessionId: "med_token", legId: "leg_token", admissionId: "adm_token",
    routingGeneration: 1,
    plan: PLAN,
    planRevision: 7,
    purpose: "inbound",
    ...over,
  });
}

const USE = { driver: "twilio" as DriverId, purpose: "inbound" as const, kind: "inbound-dial-action", accountSid: "ACtest", callSid: "CAtest", legId: "leg_token" };
function spend(token: string, over: Partial<typeof USE> = {}) {
  return spendInstructionToken(token, { ...USE, ...over });
}

describe("instruction tokens", () => {
  beforeEach(async () => {
    await resetDb();
    await db.insert(tenants).values({ id: "tnt_token", name: "Token" });
    await db.insert(clients).values({ id: "cli_token", tenantId: "tnt_token", name: "Token" });
    await db.insert(interactions).values({ id: "int_token", tenantId: "tnt_token", clientId: "cli_token", direction: "inbound", routingGeneration: 1 });
    await db.insert(mediaSessions).values({ id: "med_token", interactionId: "int_token", kind: "main-customer" });
    await db.insert(legs).values({ id: "leg_token", interactionId: "int_token", tenantId: "tnt_token", role: "customer", state: "answered" });
    await db.insert(operations).values({ id: "opr_token", tenantId: "tnt_token", clientId: "cli_token", interactionId: "int_token", kind: "admit-customer-leg", effectObservation: "member.joined", effectDeadline: new Date(Date.now() + 60_000) });
    await db.insert(admissions).values({ id: "adm_token", interactionId: "int_token", mediaSessionId: "med_token", legId: "leg_token", operationId: "opr_token", routingGeneration: 1, role: "customer", state: "admitted" });
    await db.insert(adapterBindings).values({ id: "bnd_token", driver: "twilio", ourId: "leg_token", ourKind: "leg", providerScope: "ACtest", providerId: "CAtest" });
  });

  it("refuses stale routing generation before spending (9L A5)", async () => {
    const { token } = await mint();
    await sql`UPDATE interactions SET routing_generation = 2`;
    expect(await spend(token)).toEqual({ status: "refused", reason: "stale_generation" });
    expect((await db.select().from(instructionTokens))[0].spentAt).toBeNull();
  });
  it.each(["callSid", "accountSid", "legId", "kind"] as const)("refuses mismatched %s without consuming the token (9L A5)", async (field) => {
    const { token } = await mint();
    expect((await spend(token, { [field]: "wrong" })).status).toBe("refused");
    expect((await db.select().from(instructionTokens))[0].spentAt).toBeNull();
    expect((await spend(token)).status).toBe("spent");
  });
  it("DT C4: refuses a spend presented from another driver's route, without consuming the token", async () => {
    const { token } = await mint();
    // Even with a binding in that driver's namespace: the engine only ever binds under the instance driver.
    await db.insert(adapterBindings).values({ id: "bnd_token_tx", driver: "telnyx", ourId: "leg_token", ourKind: "leg", providerScope: "ACtest", providerId: "CAtest" });
    expect(await spend(token, { driver: "telnyx" })).toEqual({ status: "refused", reason: "driver_not_instance_driver" });
    expect((await db.select().from(instructionTokens))[0].spentAt).toBeNull();
    expect((await spend(token)).status).toBe("spent");
  });
  it("refuses a different handler purpose without consuming the token (9L A5)", async () => {
    const { token } = await mint();
    expect((await spendInstructionToken(token, { ...USE, purpose: "agent-join" })).status).toBe("refused");
    expect((await spend(token)).status).toBe("spent");
  });
  it.each(["admission", "session", "interaction", "leg", "binding"])("refuses revoked %s authority (9L A5)", async (authority) => {
    const { token } = await mint();
    if (authority === "admission") await sql`UPDATE admissions SET state = 'refused'`;
    if (authority === "session") await sql`UPDATE media_sessions SET state = 'ended'`;
    if (authority === "interaction") await sql`UPDATE interactions SET state = 'closed'`;
    if (authority === "leg") await sql`UPDATE legs SET state = 'ended'`;
    if (authority === "binding") await sql`UPDATE adapter_bindings SET state = 'ended'`;
    expect((await spend(token)).status).toBe("refused");
    expect((await db.select().from(instructionTokens))[0].spentAt).toBeNull();
  });
  it("checks expiry after waiting for the token lock (9L A5/B1)", async () => {
    const { token } = await mint({ ttlSeconds: 1 });
    // It expires in 300 ms, not at the shortest TTL a mint takes (1 s): the spend below starts at once, well before then.
    await sql`UPDATE instruction_tokens SET expires_at = clock_timestamp() + interval '300 milliseconds'`;
    let pending: ReturnType<typeof spend> | undefined;
    await sql.begin(async (tx) => {
      await tx`SELECT id FROM instruction_tokens FOR UPDATE`;
      pending = spend(token);
      let blocked = false;
      for (let i = 0; i < 50; i++) {
        const [row] = await sql`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND query LIKE '%instruction_tokens%'`;
        if (row.n > 0) { blocked = true; break; }
        await sql`SELECT pg_sleep(0.02)`;
      }
      expect(blocked).toBe(true);
      await tx`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM
        ((SELECT expires_at FROM instruction_tokens LIMIT 1) - clock_timestamp()))) + 0.05)`;
    });
    expect(await pending).toEqual({ status: "refused", reason: "expired" });
    expect((await db.select().from(instructionTokens))[0].spentAt).toBeNull();
  });
  it("refuses legacy unbound token plans without spending them (9L A5)", async () => {
    const { token } = await mint();
    await sql`UPDATE instruction_tokens SET plan = ${JSON.stringify(PLAN)}::jsonb`;
    expect((await spend(token)).status).toBe("refused");
    expect((await db.select().from(instructionTokens))[0].spentAt).toBeNull();
  });
  it("refuses unimplemented purpose authority instead of borrowing inbound checks (9L A5)", async () => {
    const { token } = await mint({ purpose: "agent-join" });
    expect(await spendInstructionToken(token, { ...USE, purpose: "agent-join" })).toEqual({ status: "refused", reason: "unsupported_purpose" });
    expect((await db.select().from(instructionTokens))[0].spentAt).toBeNull();
  });
  it("mints an itk_ id and returns a secret that is never stored", async () => {
    const { id, token } = await mint();
    expect(hasPrefix(id, "itk")).toBe(true);
    expect(token.length).toBeGreaterThan(32);

    const [row] = await db.select().from(instructionTokens);
    expect(row.tokenHash).not.toBe(token);
    // The raw token must appear nowhere in the row.
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("spends a fresh token and returns the plan at its revision", async () => {
    const { token } = await mint();
    const out = await spend(token);
    expect(out.status).toBe("spent");
    if (out.status === "spent") {
      expect(out.plan).toEqual(PLAN);
      expect(out.planRevision).toBe(7);
      expect(out.routingGeneration).toBe(1);
      expect(out.purpose).toBe("inbound");
    }
  });

  // OB-9 + freeze correction `9C` B: a second presentation is REFUSED (already spent), not deduplicated onto the first.
  // Until XP-13 can tell a lost-response retry from reuse by another call, both are refused: the refusal stands until
  // the distinction is established, never the other way round.
  it("distinguishes unknown, expired and already-spent", async () => {
    expect(await spend("never-minted")).toEqual({ status: "refused", reason: "unknown" });

    const { token: expiring } = await mint({ ttlSeconds: 1 });
    await sql`UPDATE instruction_tokens SET expires_at = now() - interval '1 second'`;
    expect(await spend(expiring)).toEqual({ status: "refused", reason: "expired" });
    // An expired token is not spent: it is left unspent.
    expect((await db.select().from(instructionTokens))[0].spentAt).toBeNull();

    const { token: spent } = await mint();
    expect((await spend(spent)).status).toBe("spent");
    expect(await spend(spent)).toEqual({ status: "refused", reason: "already_spent" });
  });

  // Several Twilio deliveries of one voice URL can race. Reading then writing
  // would let them all pass; only a conditional update makes the token single-use.
  it("lets exactly one of many concurrent presentations win", async () => {
    const { token } = await mint();
    const outs = await Promise.all(Array.from({ length: 10 }, () => spend(token)));
    expect(outs.filter((o) => o.status === "spent")).toHaveLength(1);
    expect(outs.filter((o) => o.status === "refused")).toHaveLength(9);
  });

  it("keeps two tokens independent", async () => {
    const a = await mint();
    const b = await mint();
    expect((await spend(a.token)).status).toBe("spent");
    expect((await spend(b.token)).status).toBe("spent");
  });
});

// The seam XP-13 will fill: a pure answer, outside the describe that resets the database. It must answer `false` today,
// or a lost-response retry would be answered with a replayed plan on evidence we do not have.
describe("instruction tokens: the same bound call", () => {
  it("treats no presentation as the same bound call until XP-13 lands", () => {
    expect(isSameBoundCall("itk_whatever", new URLSearchParams({ CallSid: "CA1" }))).toBe(false);
  });
});
