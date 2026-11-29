import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { destinations } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { captchaPublic } from "@/lib/anti-spam/captcha";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft, createRecipientDraft, loadRecipientByToken, saveDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { deriveRightsToken } from "@/lib/responses/tokens";
import { rightsDelete, rightsEdit } from "@/lib/responses/rights";
import { addRecipients, listRecipients } from "@/lib/recipients/service";
import { deriveRecipientToken } from "@/lib/recipients/tokens";
import { leaseJobs } from "@/lib/jobs/service";
import { processBatch } from "@/lib/jobs/worker";
import { registerAllHandlers } from "@/lib/jobs/register";
import { enqueueResponseDeliveries } from "./enqueue";
import * as outbound from "./outbound";

const SECRET = "whsec_test_0123456789abcdef";
const ACTOR = { type: "user", id: "usr_test" } as const;

// Editing enabled so rightsEdit works; name/note keep fixtures tiny.
const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1", required: true, validation: {} },
    { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
  ],
  hiddenFields: [],
  screens: { thankYou: { title: "Thanks" } },
  settings: { editing: { enabled: true, windowDays: 30 } },
};

const req = () => new Request("https://x/", { headers: {} });

async function formFixture(key: string): Promise<string> {
  const { formId } = await importDefinition(def as never, { key, name: "Events Form", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  return formId;
}

/** Anonymous draft + submit; backdates startedAt clear of the fill_time spam signal. */
async function submitted(formKey: string): Promise<string> {
  const d = await createDraft({ formKey, hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
  const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", note: "hi" } } as never, { nowDate: "2026-08-23" });
  if (!r.ok) throw new Error(r.code);
  return d.responseId;
}

async function seedWebhook(formId: string, events: string[], url = "http://127.0.0.1:9/hook"): Promise<string> {
  const id = newId("dst");
  await db.insert(destinations).values({
    id,
    formId,
    type: "webhook",
    config: { type: "webhook", url, events, secretEnc: encryptSecret(SECRET), profile: "den" },
  });
  return id;
}

async function seedEmailNotify(formId: string, frequency = "immediate"): Promise<string> {
  const id = newId("dst");
  await db.insert(destinations).values({
    id,
    formId,
    type: "email_notify",
    frequency,
    config: { type: "email_notify", to: ["ops@example.com"] },
  });
  return id;
}

async function seedFennec(formId: string): Promise<string> {
  const id = newId("dst");
  await db.insert(destinations).values({ id, formId, type: "fennec", config: { type: "fennec", mapping: {} } });
  return id;
}

async function seedAutoReply(formId: string): Promise<string> {
  const id = newId("dst");
  await db.insert(destinations).values({
    id,
    formId,
    type: "auto_reply",
    config: { type: "auto_reply", emailFieldId: "name", includeAnswers: false, includeRightsLink: false },
  });
  return id;
}

async function drive(): Promise<void> {
  const jobs = await leaseJobs(db, "test", 10);
  await processBatch(db, jobs);
}

describe("delivery event fan-out (§8/§10)", () => {
  let server: Server | undefined;

  beforeEach(async () => {
    await resetDb();
    registerAllHandlers();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) {
      await new Promise((resolve) => server!.close(resolve));
      server = undefined;
    }
  });

  /** Local receiver + pinned resolver — the same seam webhook.int.test.ts uses. */
  async function startReceiver(respond: (n: number) => { status: number; body: string }): Promise<{ url: string; captured: string[] }> {
    const captured: string[] = [];
    server = createServer((req2, res) => {
      const chunks: Buffer[] = [];
      req2.on("data", (c: Buffer) => chunks.push(c));
      req2.on("end", () => {
        captured.push(Buffer.concat(chunks).toString("utf8"));
        const r = respond(captured.length);
        res.statusCode = r.status;
        res.setHeader("content-type", "application/json");
        res.end(r.body);
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server!.address() as AddressInfo;
    vi.spyOn(outbound, "resolveOutboundUrl").mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    return { url: `http://127.0.0.1:${port}/hook`, captured };
  }

  it("edited: a subscribed webhook gets a pending delivery + job; email_notify gets none", async () => {
    const formId = await formFixture("evedit");
    const responseId = await submitted("evedit");
    const webhookId = await seedWebhook(formId, ["response.edited"]);
    await seedEmailNotify(formId);

    const r = await rightsEdit(deriveRightsToken(responseId), req(), { answers: { name: "Ada B", note: "x" } });
    expect(r.ok).toBe(true);

    const rows = await sql`SELECT destination_id, event, status, response_id, recipient_id FROM deliveries`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      destination_id: webhookId,
      event: "response.edited",
      status: "pending",
      response_id: responseId,
      recipient_id: null,
    });
    const jobs = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0].status).toBe("pending");
  });

  it("deleted: pending submit deliveries cancel; webhook AND fennec each get an un-cancelled response.deleted delivery (ruling 12)", async () => {
    const formId = await formFixture("evdel");
    const webhookId = await seedWebhook(formId, ["response.submitted", "response.deleted"]);
    const fennecId = await seedFennec(formId);
    const responseId = await submitted("evdel");
    expect((await sql`SELECT count(*)::int AS n FROM deliveries WHERE event = 'response.submitted' AND status = 'pending'`)[0].n).toBe(2);

    const r = await rightsDelete(deriveRightsToken(responseId), req());
    expect(r).toMatchObject({ ok: true, alreadyDeleted: false });

    const submitRows = await sql`SELECT status FROM deliveries WHERE event = 'response.submitted'`;
    expect(submitRows.map((x) => x.status)).toEqual(["cancelled", "cancelled"]);
    const delRows = await sql`SELECT destination_id, status FROM deliveries WHERE event = 'response.deleted'`;
    expect(delRows).toHaveLength(2);
    for (const row of delRows) expect(row.status).toBe("pending");
    expect(new Set(delRows.map((x) => x.destination_id))).toEqual(new Set([webhookId, fennecId]));
  });

  it("a response.deleted webhook delivery survives the tombstone and delivers the minimal envelope", async () => {
    const { url, captured } = await startReceiver(() => ({ status: 200, body: "{}" }));
    const formId = await formFixture("evdrive");
    await seedWebhook(formId, ["response.deleted"], url);
    const responseId = await submitted("evdrive");
    const r = await rightsDelete(deriveRightsToken(responseId), req());
    expect(r).toMatchObject({ ok: true });
    await drive();

    expect(captured).toHaveLength(1);
    const envelope = JSON.parse(captured[0]);
    expect(envelope.type).toBe("response.deleted");
    expect(envelope.response).toEqual({ id: responseId, status: "deleted" });
    const [row] = await sql`SELECT status FROM deliveries WHERE event = 'response.deleted'`;
    expect(row.status).toBe("delivered");
  });

  it("opened/started: first recipient draft emits ONE recipient.opened, a revisit none, first answer save ONE recipient.started; recipient envelopes deliver", async () => {
    const { url, captured } = await startReceiver(() => ({ status: 200, body: "{}" }));
    const formId = await formFixture("evrcp");
    await seedWebhook(formId, ["recipient.opened", "recipient.started"], url);
    await addRecipients(formId, ACTOR, [{ email: "r@client.com" }], { authMode: "link", singleUse: false });
    const [{ id: recipientId }] = await listRecipients(formId);

    const load = async () => {
      const row = await loadRecipientByToken(deriveRecipientToken(recipientId));
      if (!row) throw new Error("recipient not found");
      return row;
    };

    const first = await load();
    const d1 = await createRecipientDraft(first.recipient, first.form, { hidden: {}, utm: {} });
    if ("error" in d1) throw new Error(d1.error);
    const opened = await sql`SELECT status, response_id, recipient_id FROM deliveries WHERE event = 'recipient.opened'`;
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ status: "pending", response_id: null, recipient_id: recipientId });

    // Revisit returns the same draft and emits NOTHING (forward-only advance).
    const second = await load();
    const d2 = await createRecipientDraft(second.recipient, second.form, { hidden: {}, utm: {} });
    if ("error" in d2) throw new Error(d2.error);
    expect(d2.existing).toBe(true);
    expect((await sql`SELECT count(*)::int AS n FROM deliveries WHERE event = 'recipient.opened'`)[0].n).toBe(1);

    // First save carrying an answer flips started → ONE emission; a second save adds none.
    const s1 = await saveDraft(d1.resumeToken, { answers: { name: "Ada" }, currentPageId: "p1", updatedAt: new Date().toISOString() });
    expect("error" in s1).toBe(false);
    expect((await sql`SELECT count(*)::int AS n FROM deliveries WHERE event = 'recipient.started'`)[0].n).toBe(1);
    const s2 = await saveDraft(d1.resumeToken, { answers: { name: "Ada", note: "x" }, currentPageId: "p1", updatedAt: new Date().toISOString() });
    expect("error" in s2).toBe(false);
    expect((await sql`SELECT count(*)::int AS n FROM deliveries WHERE event = 'recipient.started'`)[0].n).toBe(1);

    // Both recipient deliveries carry jobs and deliver recipient-subject envelopes.
    expect((await sql`SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'delivery.run'`)[0].n).toBe(2);
    await drive();
    expect(captured).toHaveLength(2);
    const types = captured.map((b) => JSON.parse(b).type).sort();
    expect(types).toEqual(["recipient.opened", "recipient.started"]);
    for (const body of captured) {
      const envelope = JSON.parse(body);
      expect(envelope.recipient.id).toBe(recipientId);
      expect(envelope.form.id).toBe(formId);
      expect(envelope.response).toBeUndefined();
    }
    const delivered = await sql`SELECT status FROM deliveries`;
    expect(delivered.map((x) => x.status)).toEqual(["delivered", "delivered"]);
  });

  it("auto_reply gate (§8): no effective captcha → only OTP-verified responses enqueue; mode 'always' without a provider stays inert", async () => {
    expect(await captchaPublic()).toBeNull(); // premise: the int env configures no captcha provider
    const formId = await formFixture("evar");
    const autoReplyId = await seedAutoReply(formId);
    const responseId = await submitted("evar"); // real submit path: unverified, default (UNSET) captcha mode
    // A held-back reply leaves a cancelled row saying why; only the rest are sends.
    const count = async () => (await sql`SELECT count(*)::int AS n FROM deliveries WHERE destination_id = ${autoReplyId} AND status <> 'cancelled'`)[0].n;
    const held = async () => (await sql`SELECT count(*)::int AS n FROM deliveries WHERE destination_id = ${autoReplyId} AND last_error = 'auto_reply_unavailable'`)[0].n;
    expect(await count()).toBe(0);
    expect(await held()).toBe(1);
    // an explicit "always" mode with NO provider configured is still no wall
    await sql`UPDATE forms SET settings = jsonb_set(settings, '{antiSpam}', '{"captcha":"always"}') WHERE id = ${formId}`;
    expect(await enqueueResponseDeliveries(db, formId, responseId, "response.submitted", {})).toBe(0);
    expect(await held()).toBe(2);
    // the OTP-verified bypass holds regardless of captcha state
    expect(await enqueueResponseDeliveries(db, formId, responseId, "response.submitted", { verified: true })).toBe(1);
    expect(await count()).toBe(1);
  });

  it("digest skip (ruling 8): hourly email_notify gets a delivery and NO job", async () => {
    const formId = await formFixture("evdig");
    await seedEmailNotify(formId, "hourly");
    await submitted("evdig");

    const rows = await sql`SELECT event, status FROM deliveries`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: "response.submitted", status: "pending" });
    expect((await sql`SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'delivery.run'`)[0].n).toBe(0);
  });

  it("daily backoff (ruling 7): consecutive_failures >= 20 schedules the job a day out", async () => {
    const formId = await formFixture("evback");
    const destId = await seedWebhook(formId, ["response.submitted"]);
    await sql`UPDATE destinations SET consecutive_failures = 20 WHERE id = ${destId}`;
    await submitted("evback");

    const [job] = await sql`SELECT run_at FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(new Date(job.run_at as string).getTime()).toBeGreaterThanOrEqual(Date.now() + 23 * 3_600_000);
  });

  it("activity: a submission records response.submit, and a delivered webhook records delivery.sent, ids only", async () => {
    const { url } = await startReceiver(() => ({ status: 200, body: '{"secret":"never in the log"}' }));
    const formId = await formFixture("evactivity");
    const destId = await seedWebhook(formId, ["response.submitted"], url);
    const responseId = await submitted("evactivity");
    await drive();

    const submits = await sql`SELECT actor_type, target_type, target_id, meta FROM audit_events WHERE action = 'response.submit'`;
    expect(submits).toHaveLength(1);
    expect(submits[0]).toMatchObject({ actor_type: "respondent", target_type: "response", target_id: responseId });
    expect(submits[0].meta).toEqual({ formId });
    const [delivery] = await sql`SELECT id FROM deliveries WHERE event = 'response.submitted'`;
    const sent = await sql`SELECT actor_type, target_type, target_id, meta FROM audit_events WHERE action = 'delivery.sent'`;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ actor_type: "system", target_type: "delivery", target_id: delivery.id });
    expect(sent[0].meta).toEqual({ destinationId: destId, event: "response.submitted" });
  });

  it("dead (ruling 6): the 8th failing attempt marks the delivery dead with ONE delivery.dead audit; the job deads", async () => {
    const { url, captured } = await startReceiver(() => ({ status: 500, body: '{"error":"boom"}' }));
    const formId = await formFixture("evdead");
    const destId = await seedWebhook(formId, ["response.submitted"], url);
    await sql`INSERT INTO users (id, email, name, role) VALUES ('usr_evdead', 'evdead@example.test', 'Admin', 'admin')`;
    await submitted("evdead");

    for (let round = 0; round < 8; round++) {
      await sql`UPDATE job_outbox SET run_at = now() WHERE kind = 'delivery.run'`;
      await drive();
    }

    expect(captured).toHaveLength(8);
    const [delivery] = await sql`SELECT status, attempts FROM deliveries`;
    expect(delivery).toMatchObject({ status: "dead", attempts: 8 });
    const audits = await sql`SELECT actor_type, target_type, target_id, meta FROM audit_events WHERE action = 'delivery.dead'`;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor_type: "system", target_type: "delivery" });
    expect(audits[0].meta).toEqual({ destinationId: destId, event: "response.submitted" });
    const [job] = await sql`SELECT status, attempts FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job).toMatchObject({ status: "dead", attempts: 8 });
    // The bell hears once, when it gave up, not on each of the seven retries before.
    expect(await sql`SELECT user_id, event, detail, count FROM notifications WHERE event = 'delivery.failed'`).toEqual([
      { user_id: "usr_evdead", event: "delivery.failed", detail: "webhook", count: 1 },
    ]);
  });
});
