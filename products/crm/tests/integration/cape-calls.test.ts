import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

/**
 * Cape → Fennec (stage 9, plan 06 P2/P3) through the real route, the stored delivery and the processor: the golden
 * fixtures packages/shared pins (the bytes Cape's builder emits), signed with the pair secret.
 */
const SECRET = "cape-fennec-integration-secret-0000000000";
process.env.CAPE_FENNEC_SECRET = SECRET;
process.env.CAPE_ORIGIN = "https://calls.test.invalid";
process.env.ALLOWED_EMAIL_DOMAINS = "codefox.ai";
process.env.APP_ORIGIN = "https://crm.test.invalid";

/**
 * Review F6 I-2: the signal worker runs against a stub model here, so what it writes onto a Cape call can be read
 * back. Nothing leaves the process.
 */
const ENRICHMENT = {
  notes: "Fennec's own notes, from a second model.",
  sentiment: "positive", next_step_committed: true, objection_raised: false, buyer_timeline_mentioned: true,
  budget_discussed: false, headline: "Fennec's own headline",
};
vi.mock("@/modules/llm/gateway-node", () => ({
  fennecGatewayClient: () => ({ configured: true, complete: async () => JSON.stringify(ENRICHMENT) }),
}));

type Json = Record<string, unknown>;
const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../packages/shared/src/contracts/fixtures/${name}`, import.meta.url), "utf8")) as
    Record<"answered" | "missed" | "event", Json>;
const completed = fixture("cape-call-completed.json");
const analyzed = fixture("cape-call-analyzed.json").event;
const deleted = fixture("cape-call-deleted.json").event;

const randomZa = () => `+2782${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

describe("Cape calls into Fennec", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let and: typeof import("drizzle-orm").and;
  let signBody: typeof import("@codefox/shared/contracts/hmac.ts").signBody;
  let signContactLookup: typeof import("@codefox/shared/contracts/contact-lookup.ts").signContactLookup;
  let webhook: typeof import("@/app/api/webhooks/cape/route").POST;
  let lookup: typeof import("@/app/api/integrations/cape/lookup/route").POST;
  let processDelivery: typeof import("@/modules/capture/service").processDelivery;
  let NextRequest: typeof import("next/server").NextRequest;

  let agentId: string;
  let jane: { id: string; phone: string };
  let acmeId: string;
  let other: { id: string; phone: string };

  const post = (body: Json, opts: { secret?: string; ip?: string } = {}) => {
    const raw = JSON.stringify(body);
    return webhook(new NextRequest("http://localhost/api/webhooks/cape", {
      method: "POST",
      body: raw,
      headers: { "content-type": "application/json", "x-codefox-signature": signBody(raw, opts.secret ?? SECRET),
        "x-forwarded-for": opts.ip ?? `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
    }));
  };

  /** Receive, then run the worker's step for the stored delivery — as `webhook.process` does. */
  const deliver = async (body: Json) => {
    const res = await post(body);
    expect(res.status).toBe(202);
    const key = `cape:${body.type}:${body.id}`;
    const [row] = await db.select().from(schema.webhookDeliveries)
      .where(and(eq(schema.webhookDeliveries.source, "cape"), eq(schema.webhookDeliveries.idempotencyKey, key)));
    expect(row).toBeDefined();
    await db.transaction((tx) => processDelivery(tx, row!.id));
    return res;
  };

  const callRow = async (interactionId: string) =>
    (await db.select().from(schema.calls).where(and(eq(schema.calls.provider, "cape"), eq(schema.calls.providerCallId, interactionId))))[0];

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, and } = await import("drizzle-orm"));
    ({ signBody } = await import("@codefox/shared/contracts/hmac.ts"));
    ({ signContactLookup } = await import("@codefox/shared/contracts/contact-lookup.ts"));
    ({ POST: webhook } = await import("@/app/api/webhooks/cape/route"));
    ({ POST: lookup } = await import("@/app/api/integrations/cape/lookup/route"));
    ({ processDelivery } = await import("@/modules/capture/service"));
    ({ NextRequest } = await import("next/server"));

    agentId = newId("usr");
    await db.insert(schema.users).values({ id: agentId, email: `hugo-${agentId}@codefox.ai`, name: "Hugo", role: "member" });
    const companyId = newId("co");
    acmeId = companyId;
    await db.insert(schema.companies).values({ id: companyId, name: "Acme Logistics" });
    jane = { id: newId("ct"), phone: randomZa() };
    other = { id: newId("ct"), phone: randomZa() };
    await db.insert(schema.contacts).values([
      { id: jane.id, firstName: "Jane", lastName: "Mokoena", companyId, phone: jane.phone, normalizedPhone: jane.phone },
      { id: other.id, firstName: "Sipho", lastName: "Dube", phone: other.phone, normalizedPhone: other.phone },
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  const answered = (over: Json = {}) => ({
    ...completed.answered,
    id: newId("int"),
    externalNumber: jane.phone,
    fennecContactId: null,
    agentEmail: `hugo-${agentId}@codefox.ai`,
    ...over,
  });

  describe("the webhook (P2)", () => {
    it("takes an answered call: a cape row on the matched contact, outcome mapped, the note on the timeline", async () => {
      const event = answered();
      expect(await (await deliver(event)).json()).toEqual({ accepted: true, replay: false });
      const row = await callRow(event.id as string);
      expect(row).toMatchObject({ provider: "cape", direction: "outbound", contactId: jane.id, ownerId: agentId,
        outcome: "call_connected", connected: true, talkTimeSec: 630, externalNumber: jane.phone,
        campaign: "October renewals", recordingUrl: `/api/calls/cape/${event.id}/recording` });
      expect(row!.endedAt?.toISOString()).toBe("2026-10-15T09:11:44.000Z");
      // The whole event, lossless — the recording's FileRef is read back from here on play.
      expect((row!.payload as Json).recording).toEqual(completed.answered.recording);
      const [activity] = await db.select().from(schema.activities).where(eq(schema.activities.id, row!.activityId!));
      expect(activity!.body).toBe("Wants a quote for three sites; send by Friday.");
      expect((activity!.payload as Json).source).toBe("cape");
    });

    it("never queues call.transcribe for a Cape call — Cape sends its own transcript", async () => {
      const event = answered();
      await deliver(event);
      const row = await callRow(event.id as string);
      const jobs = await db.select().from(schema.jobOutbox).where(eq(schema.jobOutbox.idempotencyKey, `call-transcribe:${row!.id}`));
      expect(jobs).toEqual([]);
    });

    it("a replay is one row: {replay: true}", async () => {
      const event = answered();
      await deliver(event);
      const again = await post(event);
      expect(await again.json()).toEqual({ accepted: true, replay: true });
      expect(await db.$count(schema.calls, and(eq(schema.calls.provider, "cape"), eq(schema.calls.providerCallId, event.id as string))))
        .toBe(1);
    });

    it("lands on fennecContactId when that contact exists, whatever the number matches", async () => {
      const event = answered({ fennecContactId: other.id });
      await deliver(event);
      expect((await callRow(event.id as string))!.contactId).toBe(other.id);
      const missing = answered({ fennecContactId: "ct_gone000000" });
      await deliver(missing);
      expect((await callRow(missing.id as string))!.contactId).toBe(jane.id);
    });

    it("never creates a contact for an unknown number", async () => {
      const before = await db.$count(schema.contacts);
      const event = answered({ externalNumber: randomZa() });
      await deliver(event);
      expect((await callRow(event.id as string))!.contactId).toBeNull();
      expect(await db.$count(schema.contacts)).toBe(before);
    });

    it("D24: a do_not_contact outcome sets the contact's do-not-call", async () => {
      const dnc = { id: newId("ct"), phone: randomZa() };
      await db.insert(schema.contacts).values({ id: dnc.id, firstName: "No", lastName: "Calls", phone: dnc.phone, normalizedPhone: dnc.phone });
      const event = answered({ externalNumber: dnc.phone, disposition: { code: "do_not_call", label: "Do not call", category: "do_not_contact" } });
      await deliver(event);
      expect((await callRow(event.id as string))!.outcome).toBe("do_not_contact");
      const [c] = await db.select({ dnc: schema.contacts.doNotCall }).from(schema.contacts).where(eq(schema.contacts.id, dnc.id));
      expect(c!.dnc).toBe(true);
    });

    it("D25: a missed inbound call becomes a call-back task", async () => {
      const number = randomZa();
      const event = { ...completed.missed, id: newId("int"), externalNumber: number };
      await deliver(event);
      const row = await callRow(event.id as string);
      expect(row).toMatchObject({ direction: "inbound", outcome: "no_answer", connected: false });
      const tasks = await db.select().from(schema.tasks).where(eq(schema.tasks.callId, row!.id));
      expect(tasks).toHaveLength(1);
    });

    it("refuses a wrong signature (401) and stores nothing", async () => {
      const event = answered();
      const res = await post(event, { secret: "x".repeat(40) });
      expect(res.status).toBe(401);
      expect(await db.$count(schema.webhookDeliveries, eq(schema.webhookDeliveries.idempotencyKey, `cape:call.completed:${event.id}`))).toBe(0);
    });

    it("refuses another organisation's call (403) and stores nothing", async () => {
      const event = answered({ orgId: "org_someone_else_com" });
      const res = await post(event);
      expect(res.status).toBe(403);
      expect(await db.$count(schema.webhookDeliveries, eq(schema.webhookDeliveries.idempotencyKey, `cape:call.completed:${event.id}`))).toBe(0);
    });

    // It used to fall back to codefox.ai's organisation (Corwin).
    it("refuses every event (503), with a log line, while this instance has no sign-in domain", async () => {
      const event = answered();
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      process.env.ALLOWED_EMAIL_DOMAINS = "";
      try {
        const res = await post(event);
        expect(res.status).toBe(503);
        expect(logged).toHaveBeenCalledWith(expect.stringContaining("ALLOWED_EMAIL_DOMAINS is empty"));
        expect(await db.$count(schema.webhookDeliveries, eq(schema.webhookDeliveries.idempotencyKey, `cape:call.completed:${event.id}`))).toBe(0);
      } finally {
        process.env.ALLOWED_EMAIL_DOMAINS = "codefox.ai";
        logged.mockRestore();
      }
    });

    it("refuses an event type the contract does not name (400)", async () => {
      const res = await post({ ...answered(), type: "call.ringing" });
      expect(res.status).toBe(400);
    });

    it("call.analyzed fills the transcript and summary; before its call it throws, so Cape retries", async () => {
      const event = answered();
      const early = { ...analyzed, id: newId("ana"), callId: event.id };
      const res = await post(early);
      expect(res.status).toBe(202);
      const [delivery] = await db.select().from(schema.webhookDeliveries)
        .where(and(eq(schema.webhookDeliveries.source, "cape"), eq(schema.webhookDeliveries.idempotencyKey, `cape:call.analyzed:${early.id}`)));
      await expect(db.transaction((tx) => processDelivery(tx, delivery!.id))).rejects.toThrow(/cape_call_not_found/);

      await deliver(event);
      await db.transaction((tx) => processDelivery(tx, delivery!.id));
      const row = await callRow(event.id as string);
      expect(row!.transcript).toBe(analyzed.transcript);
      expect(row!.aiSummary).toBe("Jane wants a quote for three sites.\nHugo will send it by Friday.");
      expect(row!.aiNotes).toBe("Send Jane a quote for three sites by Friday.");
      const transcribe = await db.select().from(schema.jobOutbox).where(eq(schema.jobOutbox.idempotencyKey, `call-transcribe:${row!.id}`));
      expect(transcribe).toEqual([]);
      // Stage 9 P5 (a real call): the agent's own note stays first on the timeline; the AI's words follow it.
      const [activity] = await db.select().from(schema.activities).where(eq(schema.activities.id, row!.activityId!));
      expect(activity!.body).toBe("Wants a quote for three sites; send by Friday.\n\nAI summary: Jane wants a quote for three sites.\n"
        + "Hugo will send it by Friday.\n\nFollow-up: Send Jane a quote for three sites by Friday.");
    });

    it("call.deleted clears what Fennec holds of the call and keeps the row and its outcome (D28)", async () => {
      const event = answered();
      await deliver(event);
      await deliver({ ...analyzed, id: newId("ana"), callId: event.id });
      await deliver({ ...deleted, id: event.id });
      const row = await callRow(event.id as string);
      expect(row).toMatchObject({ outcome: "call_connected", recordingUrl: null, transcript: null, aiSummary: null, aiNotes: null, aiSignals: null });
      expect((row!.payload as Json).recording).toBeNull();
      const [activity] = await db.select().from(schema.activities).where(eq(schema.activities.id, row!.activityId!));
      expect((activity!.payload as Json).recordingUrl).toBeNull();
      // The AI's words go with the transcript; the agent's note is Fennec's record of the call and stays.
      expect(activity!.body).toBe("Wants a quote for three sites; send by Friday.");
    });
    /** Every delivery Fennec stored for one Cape call: its completed, its analyses, its deletion. */
    const deliveriesOf = (interactionId: string) =>
      sql<{ idempotency_key: string; status: string; payload: Json }[]>`SELECT idempotency_key, status, payload FROM webhook_deliveries
        WHERE source = 'cape' AND (payload->>'id' = ${interactionId} OR payload->>'callId' = ${interactionId})`;

    it("REVIEW I-1: after call.deleted, no copy of the transcript remains anywhere in Fennec", async () => {
      const event = answered();
      await deliver(event);
      await deliver({ ...analyzed, id: newId("ana"), callId: event.id });
      await deliver({ ...deleted, id: event.id });
      const rows = await sql`SELECT idempotency_key FROM webhook_deliveries WHERE source = 'cape' AND payload::text LIKE ${"%" + "quote for three sites." + "%"} AND payload->>'callId' = ${event.id as string}`;
      expect(rows.map((r) => r.idempotency_key)).toEqual([]);
    });

    it("F6 I-1: call.deleted leaves each stored delivery a tombstone — no transcript, summary, note or number — keyed as before", async () => {
      const event = answered();
      await deliver(event);
      await deliver({ ...analyzed, id: newId("ana"), callId: event.id });
      await deliver({ ...deleted, id: event.id });
      const rows = await deliveriesOf(event.id as string);
      expect(rows.map((r) => r.idempotency_key.split(":")[1]).sort()).toEqual(["call.analyzed", "call.completed", "call.deleted"]);
      for (const { payload } of rows) {
        const text = JSON.stringify(payload);
        // The note ("Wants a quote for three sites; …"), the transcript and the summary all say it.
        expect(text).not.toContain("three sites");
        expect(text).not.toContain(jane.phone);
        for (const key of ["transcript", "summary", "note", "externalNumber", "agentEmail", "recording"]) expect(payload).not.toHaveProperty(key);
      }
      // The keys stay, so a replay of what Cape sent before is still one: nothing comes back.
      expect(await (await post(event)).json()).toEqual({ accepted: true, replay: true });
      expect(JSON.stringify((await deliveriesOf(event.id as string)).map((r) => r.payload))).not.toContain("three sites");
    });

    it("REVIEW M-1: a call.analyzed processed after call.deleted does not bring the transcript back", async () => {
      const event = answered();
      await deliver(event);
      const late = { ...analyzed, id: newId("ana"), callId: event.id };
      const res = await post(late);
      expect(res.status).toBe(202);
      await deliver({ ...deleted, id: event.id });
      const [d] = await db.select().from(schema.webhookDeliveries)
        .where(and(eq(schema.webhookDeliveries.source, "cape"), eq(schema.webhookDeliveries.idempotencyKey, `cape:call.analyzed:${late.id}`)));
      await db.transaction((tx) => processDelivery(tx, d!.id));
      const row = await callRow(event.id as string);
      expect(row!.transcript).toBeNull();
    });

    it("F6 M-1: a call.analyzed that arrives after call.deleted is skipped, and Fennec keeps none of its text", async () => {
      const event = answered();
      await deliver(event);
      await deliver({ ...deleted, id: event.id });
      const late = { ...analyzed, id: newId("ana"), callId: event.id };
      await deliver(late);
      const row = await callRow(event.id as string);
      expect(row).toMatchObject({ transcript: null, aiSummary: null, aiNotes: null });
      const [activity] = await db.select().from(schema.activities).where(eq(schema.activities.id, row!.activityId!));
      expect(activity!.body).toBe("Wants a quote for three sites; send by Friday.");
      const [stored] = (await deliveriesOf(event.id as string)).filter((r) => r.idempotency_key === `cape:call.analyzed:${late.id}`);
      expect(stored).toMatchObject({ status: "skipped" });
      expect(JSON.stringify(stored!.payload)).not.toContain("three sites");
    });
  });

  describe("Fennec's signal worker on a Cape call (review F6 I-2)", () => {
    it("writes only the signals: the agent's note, Cape's summary and the timeline stay as call.analyzed left them", async () => {
      const { features } = await import("@/config/env");
      const { dispatchJob } = await import("@/worker/handlers");
      vi.spyOn(features, "callSignalExtraction").mockReturnValue(true);
      const event = answered();
      await deliver(event);
      const long = `${analyzed.transcript as string}\n${"Agent: and the second site is in Durban.\n".repeat(8)}`;
      await deliver({ ...analyzed, id: newId("ana"), callId: event.id, transcript: long });
      const before = await callRow(event.id as string);
      const [activityBefore] = await db.select().from(schema.activities).where(eq(schema.activities.id, before!.activityId!));
      // call.analyzed queued the extraction, as for a CloudTalk transcript.
      expect(await db.$count(schema.jobOutbox, eq(schema.jobOutbox.idempotencyKey, `call-signals:${before!.id}`))).toBe(1);

      await dispatchJob({ id: newId("job"), kind: "call.extract_signals", payload: { callId: before!.id }, attempts: 1, maxAttempts: 3,
        lockedBy: "test", leaseGeneration: 1, leaseExpiresAt: new Date(Date.now() + 60_000) });

      const after = await callRow(event.id as string);
      expect(after!.aiSignals).toMatchObject({ sentiment: "positive", headline: "Fennec's own headline" });
      expect(after).toMatchObject({ aiSummary: before!.aiSummary, aiNotes: before!.aiNotes });
      const [activity] = await db.select().from(schema.activities).where(eq(schema.activities.id, after!.activityId!));
      expect(activity).toMatchObject({ body: activityBefore!.body, outcomeSummary: activityBefore!.outcomeSummary });
      vi.restoreAllMocks();
    });
  });

  describe("the contact lookup (P3)", () => {
    const ask = (body: Json, opts: { secret?: string; now?: () => Date } = {}) => {
      const raw = JSON.stringify(body);
      return lookup(new NextRequest("http://localhost/api/integrations/cape/lookup", {
        method: "POST", body: raw,
        headers: { ...signContactLookup(raw, opts.secret ?? SECRET, opts.now), "x-forwarded-for": `10.8.${Math.floor(Math.random() * 250)}.1` },
      }));
    };

    it("names the one contact on a number, with company, owner, link and do-not-call", async () => {
      const res = await ask({ e164: jane.phone });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ matches: [{ contactId: jane.id, name: "Jane Mokoena", company: "Acme Logistics", companyId: acmeId,
        url: `https://crm.test.invalid/contacts/${jane.id}`, ownerEmail: null, doNotCall: false,
        record: { kind: "contact", id: jane.id, label: "Contact", stage: null, ownerName: null } }] });
    });

    /**
     * Bastian: an inbound call opens the page to read before answering. The record is the open opportunity,
     * else the working lead (over a parked one), with its stage and owner as this instance names them; the same
     * standing rides `find_contact_by_phone`.
     */
    it("names the record to open: the working lead, then the open opportunity once there is one", async () => {
      const { leadStages } = await import("@/modules/settings/option-lists");
      const { findContactByPhone } = await import("@/modules/calls/attribution");
      const number = randomZa();
      const person = newId("ct"), brandId = newId("br"), pipelineId = newId("pl"), stageId = newId("stg");
      await db.insert(schema.contacts).values({ id: person, firstName: "Thabo", lastName: "Nkosi", phone: number, normalizedPhone: number });
      await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Standing Brand" });
      const parked = newId("ld"), working = newId("ld");
      await db.insert(schema.leads).values([
        { id: working, contactId: person, brandId, status: "contacted", ownerId: agentId, createdAt: new Date(Date.now() - 86_400_000) },
        { id: parked, contactId: person, brandId, status: "nurture", createdAt: new Date() },
      ]);
      const label = (await leadStages(db)).find((st) => st.key === "contacted")!.label;
      const first = await (await ask({ e164: number })).json() as { matches: { ownerEmail: string | null; record: unknown }[] };
      expect(first.matches[0]).toMatchObject({ ownerEmail: `hugo-${agentId}@codefox.ai`,
        record: { kind: "lead", id: working, label: "Lead", stage: label, ownerName: "Hugo" } });

      await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Standing Pipeline" });
      await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Proposal sent", slug: "proposal-sent", position: 0 });
      const dealId = newId("dl");
      await db.insert(schema.deals).values({ id: dealId, pipelineId, stageId, contactId: person, status: "open", title: "Renewal", ownerId: agentId });
      const then = await (await ask({ e164: number })).json() as { matches: { record: unknown }[] };
      const record = { kind: "deal", id: dealId, label: "Opportunity", stage: "Proposal sent", ownerName: "Hugo" };
      expect(then.matches[0]!.record).toEqual(record);
      expect(await findContactByPhone(db, number)).toMatchObject({ id: person, standing: { ...record, ownerEmail: `hugo-${agentId}@codefox.ai` } });
    });

    it("answers none for an unknown number", async () => {
      expect(await (await ask({ e164: randomZa() })).json()).toEqual({ matches: [] });
    });

    it("matches a switchboard (HQ) or direct line too — two people on one HQ are two matches", async () => {
      const hq = randomZa();
      const a = newId("ct"), b = newId("ct");
      await db.insert(schema.contacts).values([
        { id: a, firstName: "Ann", lastName: "One", hqPhone: hq },
        { id: b, firstName: "Ben", lastName: "Two", directPhone: `+27 ${hq.slice(3, 5)} ${hq.slice(5)}` },
      ]);
      const body = await (await ask({ e164: hq })).json() as { matches: { contactId: string }[] };
      expect(body.matches.map((m) => m.contactId).sort()).toEqual([a, b].sort());
    });

    /**
     * Review F6, after F4's C1: Cape now asks Fennec before every dial and dials on a "no do-not-call" answer. An
     * archived contact who asked not to be called was left out of the answer, so Cape heard "nobody here" and dialled.
     * Archived people stay out of the ringing card — except the ones whose do-not-call has to travel.
     */
    it("answers with an archived contact who is do-not-call, and leaves other archived contacts out", async () => {
      const number = randomZa();
      const gone = newId("ct"), quiet = newId("ct");
      await db.insert(schema.contacts).values([
        { id: gone, firstName: "Archived", lastName: "Dnc", phone: number, normalizedPhone: number, doNotCall: true, archivedAt: new Date() },
      ]);
      const body = await (await ask({ e164: number })).json() as { matches: { contactId: string; doNotCall: boolean }[] };
      expect(body.matches).toEqual([expect.objectContaining({ contactId: gone, doNotCall: true })]);

      const other = randomZa();
      await db.insert(schema.contacts).values({ id: quiet, firstName: "Archived", lastName: "Fine", hqPhone: other, archivedAt: new Date() });
      expect(await (await ask({ e164: other })).json()).toEqual({ matches: [] });
    });

    it("caps matches at five", async () => {
      const hq = randomZa();
      await db.insert(schema.contacts).values(Array.from({ length: 7 }, (_, i) => ({ id: newId("ct"), firstName: `P${i}`, hqPhone: hq })));
      const body = await (await ask({ e164: hq })).json() as { matches: unknown[] };
      expect(body.matches).toHaveLength(5);
    });

    it("refuses a bad signature and a stale request (401), and a number that is not E.164 (400)", async () => {
      expect((await ask({ e164: jane.phone }, { secret: "y".repeat(40) })).status).toBe(401);
      expect((await ask({ e164: jane.phone }, { now: () => new Date(Date.now() - 600_000) })).status).toBe(401);
      expect((await ask({ e164: "0821234567" })).status).toBe(400);
    });
  });
});
