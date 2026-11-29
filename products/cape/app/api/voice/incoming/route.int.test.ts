import { createHash } from "node:crypto";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { getExpectedTwilioSignature } from "twilio";
import { createHmac } from "node:crypto";
import { after, NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ringbackUrl } from "@/lib/driver/twilio/ringback";

import { db, sql } from "@/lib/db/client";
import { admissions, callEvents, decisions, instructionTokens, interactions, legs, mediaSessions, resources } from "@/lib/db/schema/engine";
import { commands, commandSubmissions } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { newId } from "@/lib/ids";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { ownerSql, resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { readCommittedPlan } from "@/lib/engine/inbound";
import { PHONE_JITTER_BUFFER, conferenceVerbAttributes, memberPolicy, memberVerbAttributes, sharedConferenceConfig } from "@/lib/driver/twilio/conference";
import { escapeXml } from "@/lib/driver/twilio/twiml";
import { planInboundCall as enginePlanInboundCall } from "@/lib/engine/inbound";
import { env } from "@/lib/config/env";
import { workerFixture } from "@/lib/test/worker";
import { planInboundCall } from "@/lib/voice/inbound";
import { attributeInboundNumber } from "@/lib/routing/attribution";
import { POST } from "./route";

// The transport is mocked; real engine/executor transactions and leases run.
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), reportInboundDelivery: vi.fn() }));
vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));
let worker: Awaited<ReturnType<typeof workerFixture>>;
async function startTestWorker() {
  worker = await workerFixture();
  vi.mocked(planInboundCall).mockImplementation(ctx => worker.plan(ctx.inboxId));
  vi.mocked(after).mockImplementation(() => {});
}

const BASE = process.env.BASE_URL!;
const PATH = "/api/voice/incoming";
const AUTH = process.env.TWILIO_AUTH_TOKEN!;
const MAPPED = "+27100000001";

function sign(url: string, form: Record<string, string>): string {
  const data = Object.keys(form)
    .sort()
    .reduce((acc, k) => acc + k + form[k], url);
  return createHmac("sha1", AUTH).update(Buffer.from(data, "utf8")).digest("base64");
}

function request(form: Record<string, string>, opts: { signature?: string | null } = {}): NextRequest {
  const body = new URLSearchParams(form).toString();
  const signature = opts.signature === undefined ? sign(`${BASE}${PATH}`, form) : opts.signature;
  const headers = new Headers({ "content-type": "application/x-www-form-urlencoded" });
  if (signature) headers.set("x-twilio-signature", signature);
  return new NextRequest(`${BASE}${PATH}`, { method: "POST", body, headers });
}

async function seedNumber() {
  const tenantId = newId("tnt");
  const clientId = newId("cli");
  await db.insert(tenants).values({ id: tenantId, name: "Codefox" });
  await db.insert(clients).values({ id: clientId, tenantId, name: "Acme" });
  await db.insert(numbers).values({
    id: newId("num"),
    e164: MAPPED,
    tenantId,
    clientId,
    label: "Acme support",
    greeting: "Welcome to Acme",
  });
  await staffTenant(tenantId); // MW-2: the queue path needs a present console
  return { tenantId, clientId };
}

const inbound = { CallSid: "CA" + "1".repeat(32), From: "+27829999999", To: MAPPED, AccountSid: process.env.TWILIO_ACCOUNT_SID!, Direction: "inbound" };

describe("inbound voice URL", () => {
  beforeEach(async () => {
    await resetDb();
    await startTestWorker();
    resetWebhookConnection();
  });

  describe("a mapped number", () => {
    it("9N commits a versioned decision, event and complete resource-fenced intent", async () => {
      await seedNumber();
      const response = await POST(request(inbound));
      expect(response.status).toBe(200);
      const body = await response.text();
      const [token] = await db.select().from(instructionTokens);
      const committed = await readCommittedPlan(token.id, env().APP_SECRET);
      const expected = conferenceVerbAttributes({ shared: sharedConferenceConfig(BASE, env().CAPE_TWILIO_CONFERENCE_REGION),
        policy: memberPolicy("customer", { preAdmitted: true, purpose: "main-customer" }), participantLabel: committed.legId,
        jitterBufferSize: PHONE_JITTER_BUFFER });
      // Driver slice 0: the plan stores the member neutrally; its Twilio spelling is still exactly these terms.
      expect(memberVerbAttributes(committed.dial.conference, { jitterBufferSize: PHONE_JITTER_BUFFER })).toEqual(expected);
      const rendered = Object.fromEntries(Array.from(body.match(/<Conference ([^>]+)>/)![1].matchAll(/(\w+)="([^"]*)"/g), match => [match[1], match[2]]));
      // 0094: a number's caller intro is off by default, so the caller waits to the ringback, not the provider's hold music.
      expect(committed.dial.waitAudio).toBe("ringback");
      const waiting = { ...expected, waitUrl: ringbackUrl(BASE), waitMethod: "GET" };
      expect(rendered).toEqual(Object.fromEntries(Object.entries(waiting).map(([key, value]) => [key, escapeXml(value)])));
      expect(body).toContain(`>${committed.mediaSessionId}</Conference>`);
      // The same terms read off the document itself, not through the helpers that built the expectation above.
      // CL-1: the customer's leg is the one that ends the conference.
      expect(body).toContain('endConferenceOnExit="true"');
      // CL-3: the first participant fixes these for the whole conference.
      expect(body).toContain("statusCallback=");
      expect(body).toContain("/api/voice/conference-status");
      expect(body).toContain("statusCallbackEvent=");
      // CL-4: a per-leg maximum duration that survives losing every process.
      expect(body).toMatch(/<Dial[^>]*timeLimit="\d+"/);
      // OB-9: the action URL is a subsequent instruction request and carries a single-use token. This entry point has
      // none: Twilio fetches the number's configured URL, which we did not mint.
      expect(body).toMatch(/action="[^"]*\/api\/voice\/dial-action\?t=[^"]+"/);
      const [decision] = await db.select().from(decisions);
      expect(decision).toBeDefined();
      const [command] = await db.select().from(commands);
      expect(command.decisionSeq).toBe(decision.seq);
      expect(command.resourceExpectations).toHaveLength(3);
      expect((await db.select().from(resources)).every(r => r.currentRevision === 1)).toBe(true);
      expect((await db.select().from(callEvents)).some(e => e.decisionSeq === decision.seq)).toBe(true);
      expect(await db.select().from(commandSubmissions)).toHaveLength(1);
    });
    it("commits initialization before returning its TwiML", async () => {
      const { tenantId, clientId } = await seedNumber();
      const res = await POST(request(inbound));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/xml");

      const body = await res.text();
      const [interaction] = await db.select().from(interactions);
      const [session] = await db.select().from(mediaSessions);
      const [leg] = await db.select().from(legs);
      const [admission] = await db.select().from(admissions);

      expect(interaction.tenantId).toBe(tenantId);
      expect(interaction.clientId).toBe(clientId);
      expect(interaction.direction).toBe("inbound");
      expect(session.kind).toBe("main-customer");
      expect(leg.role).toBe("customer");

      // OB-8: the document describes state that is already committed.
      expect(body).toContain(`<Conference`);
      expect(body).toContain(session.id);
      expect(body).toContain(`participantLabel="${leg.id}"`);

      // AD-2: pre-admitted on a path we control, so not created muted.
      expect(admission.state).toBe("admitted");
      expect(admission.legId).toBe(leg.id);
      expect(admission.mediaSessionId).toBe(session.id);
      expect(body).toContain('muted="false"');
    });

    it("keeps the agent greeting off the caller document (9L A9)", async () => {
      await seedNumber();
      const body = await (await POST(request(inbound))).text();
      expect(body).not.toContain("Welcome to Acme");
      expect(body).not.toContain("<Say");
    });

    it("links the applied receipt to initialization (9L A1)", async () => {
      await seedNumber();
      await POST(request(inbound));
      const [row] = await db.select().from(observationInbox);
      expect(row.signatureVerified).toBe("yes");
      expect(row.state).toBe("applied");
      expect(row.eventType).toBe("instruction-request:incoming");
    });
  });

  describe("an unmapped number", () => {
    it("quarantines and refuses the missing out-of-domain fallback (9L A8)", async () => {
      await seedNumber();
      const res = await POST(request({ ...inbound, To: "+27100000999" }));
      expect(res.status).toBe(503);

      const body = await res.text();
      expect(body).not.toContain("<Say");
      expect(body).not.toContain("<Hangup/>");
      expect(body).not.toContain("Hangup");
      expect((await db.select().from(observationInbox))[0].state).toBe("quarantined");
      expect(body).not.toContain("<Conference");

      // OBS-2: an unattributed call must reach no tenant's state.
      expect(await db.select().from(interactions)).toHaveLength(0);
      expect(await db.select().from(mediaSessions)).toHaveLength(0);
      expect(await db.select().from(admissions)).toHaveLength(0);
    });
  });

  describe("an unverified request", () => {
    // OB-6: the URL is ours. A signature computed over another host must not validate however the request presents
    // itself; and a request with no signature at all is refused like a wrong one.
    it("is refused, and creates no interaction: a wrong signature, none at all, or one signed for a different host", async () => {
      await seedNumber();
      for (const [why, signature] of [["wrong", "not-a-signature"], ["absent", null], ["another host", sign(`https://evil.example${PATH}`, inbound)]] as const)
        expect((await POST(request(inbound, { signature }))).status, why).toBe(403);
      expect(await db.select().from(interactions)).toHaveLength(0);
    });

    it("is still persisted, marked refused, so it is diagnosable", async () => {
      await seedNumber();
      await POST(request(inbound, { signature: "not-a-signature" }));
      const [row] = await db.select().from(observationInbox);
      expect(row.signatureVerified).toBe("no");
      expect(row.state).toBe("refused");
    });
  });
});

describe("9L request-boundary regressions", () => {
  beforeEach(async () => { await resetDb(); await startTestWorker(); resetWebhookConnection(); });
  it("keeps the action token valid for Dial plus bounded delivery allowance (A6)", async () => {
    await seedNumber();
    await POST(request(inbound));
    const [token] = await db.select().from(instructionTokens);
    expect(token.expiresAt.getTime() - token.createdAt.getTime()).toBeGreaterThanOrEqual((14400 + 300) * 1000);
    expect(token.expiresAt.getTime() - token.createdAt.getTime()).toBeLessThan((14400 + 300 + 2) * 1000 + 1000);
  });
  it("rolls back initialization and its receipt disposition when token insert fails (A1/A2)", async () => {
    await seedNumber();
    await ownerSql`CREATE FUNCTION cape_test_token_failure() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'token insert failed'; END $$ LANGUAGE plpgsql`;
    await ownerSql`CREATE TRIGGER cape_test_token_failure BEFORE INSERT ON instruction_tokens
      FOR EACH ROW EXECUTE FUNCTION cape_test_token_failure()`;
    try {
      expect((await POST(request(inbound))).status).toBe(503);
      expect(await db.select().from(interactions)).toHaveLength(0);
      expect(await db.select().from(adapterBindings)).toHaveLength(0);
      expect(await db.select().from(admissions)).toHaveLength(0);
      expect(await db.select().from(instructionTokens)).toHaveLength(0);
      expect(await db.select().from(decisions)).toHaveLength(0);
      expect(await db.select().from(commands)).toHaveLength(0);
      expect(await db.select().from(callEvents)).toHaveLength(0);
      expect(await db.select().from(resources)).toHaveLength(0);
      expect((await db.select().from(observationInbox))[0].state).toBe("pending");
    } finally {
      await ownerSql`DROP TRIGGER cape_test_token_failure ON instruction_tokens`;
      await ownerSql`DROP FUNCTION cape_test_token_failure()`;
    }
    expect((await POST(request(inbound))).status).toBe(200);
    expect(await db.select().from(interactions)).toHaveLength(1);
  });
  it("rejects invalid XML before committing admission or token (A10)", async () => {
    await seedNumber();
    const attribution = await attributeInboundNumber(MAPPED);
    if (attribution.state !== "attributed") throw new Error("fixture not attributed");
    const receipt = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null,
      signatureVerified: true, verification: verificationEvidence({ valid: true, keyUsed: "current" }, `${BASE}${PATH}`, "form", { current: AUTH }),
      rawBody: Buffer.from(new URLSearchParams(inbound).toString()), receivedAt: new Date(),
      contentType: "application/x-www-form-urlencoded", url: `${BASE}${PATH}`, headers: {}, idempotencyToken: null });
    await expect(enginePlanInboundCall(worker.engine, { attribution, inboxId: receipt.inboxId, accountSid: inbound.AccountSid,
      callSid: inbound.CallSid, baseUrl: BASE, region: "\uffff" }, env().APP_SECRET)).rejects.toThrow("XML");
    expect(await db.select().from(interactions)).toHaveLength(0);
    expect(await db.select().from(admissions)).toHaveLength(0);
    expect(await db.select().from(instructionTokens)).toHaveLength(0);
    expect((await db.select().from(observationInbox))[0].state).toBe("pending");
  });
  it.each([false, true])("refuses distinct signed destinations in either order: %s (A3)", async (reverse) => {
    await seedNumber();
    const values = reverse ? ["+27100000999", MAPPED] : [MAPPED, "+27100000999"];
    const form = new URLSearchParams(inbound);
    form.delete("To");
    for (const value of values) form.append("To", value);
    const signature = getExpectedTwilioSignature(AUTH, `${BASE}${PATH}`, { ...inbound, To: values });
    const res = await POST(new NextRequest(`${BASE}${PATH}`, { method: "POST", body: form.toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signature } }));
    expect(res.status).toBe(403);
    expect(await db.select().from(interactions)).toHaveLength(0);
    expect((await db.select().from(observationInbox))[0].state).toBe("quarantined");
  });
  it.each([{ AccountSid: "ACother" }, { CallSid: "CAinvalid" }, { Direction: "outbound-api" }])("refuses authenticated but invalid PSTN entry identity %j (A3)", async (fields) => {
    await seedNumber();
    expect((await POST(request({ ...inbound, ...fields }))).status).toBe(403);
    expect(await db.select().from(interactions)).toHaveLength(0);
  });
  it("bounds the raw request allocation before parsing (A7)", async () => {
    const res = await POST(new NextRequest(`${BASE}${PATH}`, { method: "POST", body: new Uint8Array(65537) }));
    expect(res.status).toBe(413);
    expect(await db.select().from(interactions)).toHaveLength(0);
  });
  it("binds one call and refuses sequential replay after a lost response/restart (A1)", async () => {
    await seedNumber();
    await POST(request(inbound)); // response deliberately discarded after commit
    resetWebhookConnection(); // simulate a new receiving process's scope
    const retry = await POST(request(inbound));
    expect(retry.status).toBe(409);
    expect(await db.select().from(interactions)).toHaveLength(1);
    const [binding] = await db.select().from(adapterBindings);
    expect(binding.providerId).toBe(inbound.CallSid);
    expect(binding.providerScope).toBe(inbound.AccountSid);
    const receipts = await db.select().from(observationInbox).orderBy(observationInbox.id);
    expect(receipts.map(r => r.state)).toEqual(["applied", "refused"]);
    const raws = await db.select().from(rawPayloads);
    expect(raws.every(r => (r.body?.disposition as { legId?: string })?.legId === binding.ourId)).toBe(true);
  });
  it("serializes concurrent first requests by provider call identity (A1)", async () => {
    await seedNumber();
    const results = await Promise.all(Array.from({ length: 4 }, () => POST(request(inbound))));
    expect(results.map(r => r.status).sort()).toEqual([200, 409, 409, 409]);
    expect(await db.select().from(interactions)).toHaveLength(1);
    expect(await db.select().from(admissions)).toHaveLength(1);
    expect(await db.select().from(adapterBindings)).toHaveLength(1);
    expect(await db.select().from(observationInbox)).toHaveLength(4);
  });
  // Review I2 (security) overrides A7's original-byte retention for an unverified request: its size and hash, never its bytes.
  it("keeps full refused verification evidence, and of malformed bytes their size and hash only (A7, review I2)", async () => {
    const start = Date.now();
    const bytes = new Uint8Array([255, 0, 97]);
    const res = await POST(new NextRequest(`${BASE}${PATH}?t=%2f`, { method: "POST", body: bytes, headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "wrong" } }));
    expect(res.status).toBe(403);
    const [raw] = await db.select().from(rawPayloads);
    expect(raw.body?.bytes).toBeUndefined();
    expect(raw.body).toMatchObject({ size: 3, sha256: createHash("sha256").update(bytes).digest("hex") });
    expect(raw.body?.verification).toMatchObject({ result: { valid: false, reason: "bad_signature" }, validator: "twilio-node@5.13.1", mode: "form" });
    expect(raw.body?.url).toBe(`${BASE}${PATH}?t=%2f`);
    expect(Date.parse(raw.body?.receivedAt as string)).toBeGreaterThanOrEqual(start);
    expect(JSON.stringify(raw.body)).not.toContain(AUTH);
  });
  it("does not guess a bare query delimiter discarded by NextRequest (A4)", async () => {
    const url = `${BASE}${PATH}?`;
    const req = new NextRequest(url, { method: "POST", body: new URLSearchParams(inbound).toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sign(url, inbound) } });
    // Next 16 normalizes this before POST receives it. OB-6 cannot recover a
    // lost spelling; configure the provider URL without a bare '?' suffix.
    expect(req.url).toBe(`${BASE}${PATH}`);
    expect((await POST(req)).status).toBe(403);
  });
  it.each(["t=%2f", "x=%7e", "x"])("OB-6 verifies the original query spelling %s (A4)", async (query) => {
    await seedNumber();
    const url = `${BASE}${PATH}?${query}`;
    const res = await POST(new NextRequest(url, { method: "POST", body: new URLSearchParams(inbound).toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sign(url, inbound) } }));
    expect(res.status).toBe(200);
  });
  it.each(["AccountSid", "CallSid", "To", "Direction"])("OBS-2 quarantines repeated %s before attribution (A3)", async (field) => {
    await seedNumber();
    const form = new URLSearchParams(inbound);
    form.append(field, inbound[field as keyof typeof inbound]);
    const signature = getExpectedTwilioSignature(AUTH, `${BASE}${PATH}`, { ...inbound, [field]: form.getAll(field) });
    const res = await POST(new NextRequest(`${BASE}${PATH}`, { method: "POST", body: form.toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signature } }));
    expect(res.status).toBe(403);
    expect(await db.select().from(interactions)).toHaveLength(0);
    expect((await db.select().from(observationInbox))[0].state).toBe("quarantined");
  });
});
