import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { asc, eq, isNotNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapAdmin, type User } from "@/lib/auth/bootstrap";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secretbox";
import { db, sql } from "@/lib/db/client";
import { auditEvents, deliveries, type DestinationConfig, destinations, forms, pairings } from "@/lib/db/schema";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { newId } from "@/lib/ids";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { resetDb } from "@/lib/test/db";
import contact from "../../templates/contact.json";
import {
  createDestination,
  listDeliveryLog,
  listDestinationsWithStats,
  replayDelivery,
  rotateWebhookSecret,
  sampleAnswersFor,
  sendTestDestination,
  setDestinationEnabled,
  updateDestination,
} from "./service";

// TEST-NET-3 literal: publicly routable per the outbound guard, no DNS.
const PUBLIC_URL = "http://203.0.113.9/hook";

interface Captured {
  headers: IncomingHttpHeaders;
  body: string;
}

let server: Server | undefined;

/**
 * Local node:http receiver. The outbound guard refuses loopback by design,
 * so tests hand sendTestDestination an injected resolveUrl that pins the
 * public-looking URL at the receiver's loopback address — exactly the seam
 * the deliverers expose.
 */
async function startReceiver(status = 200): Promise<{ url: string; captured: Captured[]; resolveUrl: (u: string) => Promise<Array<{ address: string; family: number }>> }> {
  const captured: Captured[] = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      captured.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server!.address() as AddressInfo;
  return {
    url: `http://203.0.113.9:${port}/hook`,
    captured,
    resolveUrl: async () => [{ address: "127.0.0.1", family: 4 }],
  };
}

async function seedUser(): Promise<User> {
  return bootstrapAdmin(db, { email: "admin@codefox.ai", name: "Pampas Admin", password: "correct-horse-battery" });
}

async function seedForm(): Promise<string> {
  const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
  return formId;
}

async function seedResponse(formId: string): Promise<string> {
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
  const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
  expect(r.ok).toBe(true);
  return d.responseId;
}

/** Direct row insert — decoupled from createDestination for log/stats/replay seeding. */
async function insertWebhookDestination(formId: string, url = PUBLIC_URL): Promise<string> {
  const id = newId("dst");
  await db.insert(destinations).values({
    id,
    formId,
    type: "webhook",
    config: { type: "webhook", url, events: ["response.submitted"], secretEnc: encryptSecret("whsec_seeded_0123456789abcdef"), profile: "den" },
  });
  return id;
}

async function insertDelivery(destinationId: string, responseId: string, status: string): Promise<string> {
  const id = newId("dlv");
  await db.insert(deliveries).values({ id, destinationId, event: "response.submitted", responseId, status });
  return id;
}

async function auditsFor(action: string) {
  return db.select().from(auditEvents).where(eq(auditEvents.action, action)).orderBy(asc(auditEvents.at));
}

function webhookConfig(row: { config: DestinationConfig }): Extract<DestinationConfig, { type: "webhook" }> {
  if (row.config.type !== "webhook") throw new Error("expected a webhook config");
  return row.config;
}

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  if (server) {
    await new Promise((resolve) => server!.close(resolve));
    server = undefined;
  }
});

describe("createDestination", () => {
  it("webhook: mints a whsec_ secret returned once, stores only secretEnc; empty log; audits", async () => {
    const user = await seedUser();
    const formId = await seedForm();

    const result = await createDestination({ type: "user", id: user.id }, formId, { type: "webhook", url: PUBLIC_URL, events: ["response.submitted"], profile: "den" });
    if ("error" in result) throw new Error(`unexpected error ${result.error}`);
    expect(result.secret).toMatch(/^whsec_/);

    const [row] = await db.select().from(destinations).where(eq(destinations.id, result.id));
    expect(row.type).toBe("webhook");
    expect(row.formId).toBe(formId);
    const config = webhookConfig(row);
    expect(decryptSecret(config.secretEnc)).toBe(result.secret);
    // The plaintext exists in the return value ONLY — never in the row.
    expect(JSON.stringify(row)).not.toContain(result.secret);

    expect(await listDeliveryLog(formId, result.id)).toEqual([]);

    const audits = await auditsFor("destination.create");
    expect(audits).toHaveLength(1);
    expect(audits[0].targetId).toBe(result.id);
    expect(audits[0].meta).toEqual({ formId, type: "webhook" });
  });

  it("webhook with a private URL is refused (webhook_url_blocked) and writes no row", async () => {
    const user = await seedUser();
    const formId = await seedForm();

    const result = await createDestination({ type: "user", id: user.id }, formId, { type: "webhook", url: "http://192.168.0.1/x", events: ["response.submitted"] });
    expect(result).toEqual({ error: "webhook_url_blocked" });
    expect(await db.select().from(destinations)).toHaveLength(0);
    expect(await auditsFor("destination.create")).toHaveLength(0);
  });

  it("fennec requires the pairing: refused without, created with", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const input = { type: "fennec", mapping: { email: "email", name: "name", message: "message" } };

    expect(await createDestination({ type: "user", id: user.id }, formId, input)).toEqual({ error: "pairing_required" });
    expect(await db.select().from(destinations)).toHaveLength(0);

    await db.insert(pairings).values({ id: newId("par"), kind: "fennec", baseUrl: "http://203.0.113.9/", secretEnc: encryptSecret("fennec_secret_0123456789") });
    const result = await createDestination({ type: "user", id: user.id }, formId, input);
    if ("error" in result) throw new Error(`unexpected error ${result.error}`);
    expect(result.secret).toBeUndefined();
    const [row] = await db.select().from(destinations).where(eq(destinations.id, result.id));
    expect(row.config).toEqual({ type: "fennec", mapping: { email: "email", name: "name", message: "message" } });
  });

  it("fennec named with no mapping starts from the form's own fields, so its leads do not arrive empty", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    await db.insert(pairings).values({ id: newId("par"), kind: "fennec", baseUrl: "http://203.0.113.9/", secretEnc: encryptSecret("fennec_secret_0123456789") });
    const result = await createDestination({ type: "user", id: user.id }, formId, { type: "fennec", mapping: {} });
    if ("error" in result) throw new Error(`unexpected error ${result.error}`);
    const [row] = await db.select().from(destinations).where(eq(destinations.id, result.id));
    expect(row.config).toEqual({ type: "fennec", mapping: { email: "email", name: "name", message: "message" } });
  });

  it("fennec accepts the partner-referral fields the renderer sends", async () => {
    // The dialog offered first name, surname and six more, the renderer read
    // them — and this validation refused every mapping that used one.
    const user = await seedUser();
    const formId = await seedForm();
    await db.insert(pairings).values({ id: newId("par"), kind: "fennec", baseUrl: "http://203.0.113.9/", secretEnc: encryptSecret("fennec_secret_0123456789") });
    const mapping = { email: "email", firstName: "name", jobTitle: "reason", vertical: "reason", location: "message" };
    const result = await createDestination({ type: "user", id: user.id }, formId, { type: "fennec", mapping });
    if ("error" in result) throw new Error(`unexpected error ${result.error}`);
    const [row] = await db.select().from(destinations).where(eq(destinations.id, result.id));
    expect(row.config).toEqual({ type: "fennec", mapping });
    // A lead field Fennec has no column for is still refused.
    expect(
      await createDestination({ type: "user", id: user.id }, formId, { type: "fennec", mapping: { email: "email", shoeSize: "name" } }),
    ).toEqual({ error: "invalid" });
  });

  it("fennec refuses a mapping with no email, on create and on edit: every delivery would fail", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    await db.insert(pairings).values({ id: newId("par"), kind: "fennec", baseUrl: "http://203.0.113.9/", secretEnc: encryptSecret("fennec_secret_0123456789") });
    expect(
      await createDestination({ type: "user", id: user.id }, formId, { type: "fennec", mapping: { name: "name", message: "message" } }),
    ).toEqual({ error: "fennec_email_required" });
    expect(await db.select().from(destinations)).toHaveLength(0);

    const created = await createDestination({ type: "user", id: user.id }, formId, { type: "fennec", mapping: { email: "email" } });
    if ("error" in created) throw new Error(created.error);
    expect(
      await updateDestination({ type: "user", id: user.id }, formId, created.id, { type: "fennec", mapping: { name: "name" } }),
    ).toEqual({ error: "fennec_email_required" });
    const [row] = await db.select().from(destinations).where(eq(destinations.id, created.id));
    expect(row.config).toEqual({ type: "fennec", mapping: { email: "email" } });
  });

  it("email_notify frequency lands in the column (never config), defaults to immediate, refused elsewhere", async () => {
    const user = await seedUser();
    const formId = await seedForm();

    const hourly = await createDestination({ type: "user", id: user.id }, formId, { type: "email_notify", to: ["ops@example.com"], frequency: "hourly" });
    if ("error" in hourly) throw new Error(hourly.error);
    const [hourlyRow] = await db.select().from(destinations).where(eq(destinations.id, hourly.id));
    expect(hourlyRow.frequency).toBe("hourly");
    // frequency is a COLUMN the digest sweep scans — never part of the config jsonb.
    expect(hourlyRow.config).toEqual({ type: "email_notify", to: ["ops@example.com"] });

    const defaulted = await createDestination({ type: "user", id: user.id }, formId, { type: "email_notify", to: ["ops@example.com"] });
    if ("error" in defaulted) throw new Error(defaulted.error);
    const [defaultRow] = await db.select().from(destinations).where(eq(destinations.id, defaulted.id));
    expect(defaultRow.frequency).toBe("immediate");

    // Only email_notify digests — the other branches' strict schemas refuse the key.
    expect(await createDestination({ type: "user", id: user.id }, formId, { type: "webhook", url: PUBLIC_URL, events: ["response.submitted"], frequency: "hourly" })).toEqual({ error: "invalid" });
  });

  it("email_notify replyToFieldId must point at an email field of the working definition", async () => {
    const user = await seedUser();
    const formId = await seedForm();

    // "name" is a short_text field in the contact template.
    const result = await createDestination({ type: "user", id: user.id }, formId, { type: "email_notify", to: ["ops@example.com"], replyToFieldId: "name" });
    expect(result).toEqual({ error: "invalid" });
    expect(await db.select().from(destinations)).toHaveLength(0);
  });
});

describe("updateDestination", () => {
  it("resets consecutive failures, clears disabled_reason, keeps the secret; audits", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const created = await createDestination({ type: "user", id: user.id }, formId, { type: "webhook", url: PUBLIC_URL, events: ["response.submitted"] });
    if ("error" in created) throw new Error(created.error);
    await sql`UPDATE destinations SET consecutive_failures = 20, disabled_reason = 'receiver_gone' WHERE id = ${created.id}`;

    const result = await updateDestination({ type: "user", id: user.id }, formId, created.id, { type: "webhook", url: PUBLIC_URL, events: ["response.submitted", "response.edited"], profile: "standard" });
    expect(result).toEqual({ ok: true });

    const [row] = await db.select().from(destinations).where(eq(destinations.id, created.id));
    expect(row.consecutiveFailures).toBe(0);
    expect(row.disabledReason).toBeNull();
    const config = webhookConfig(row);
    expect(config.events).toEqual(["response.submitted", "response.edited"]);
    expect(config.profile).toBe("standard");
    // Rotation is a separate action — the update kept the original secret.
    expect(decryptSecret(config.secretEnc)).toBe(created.secret);

    const audits = await auditsFor("destination.update");
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toEqual({ formId, destinationId: created.id });
  });

  it("never accepts secretEnc from input", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const created = await createDestination({ type: "user", id: user.id }, formId, { type: "webhook", url: PUBLIC_URL, events: ["response.submitted"] });
    if ("error" in created) throw new Error(created.error);

    const result = await updateDestination({ type: "user", id: user.id }, formId, created.id, { type: "webhook", url: PUBLIC_URL, events: ["response.submitted"], secretEnc: encryptSecret("attacker") });
    expect(result).toEqual({ error: "invalid" });
    const [row] = await db.select().from(destinations).where(eq(destinations.id, created.id));
    expect(decryptSecret(webhookConfig(row).secretEnc)).toBe(created.secret);
  });

  it("email_notify frequency update persists immediate \u2192 daily", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const created = await createDestination({ type: "user", id: user.id }, formId, { type: "email_notify", to: ["ops@example.com"] });
    if ("error" in created) throw new Error(created.error);

    const result = await updateDestination({ type: "user", id: user.id }, formId, created.id, { type: "email_notify", to: ["ops@example.com"], frequency: "daily" });
    expect(result).toEqual({ ok: true });
    const [row] = await db.select().from(destinations).where(eq(destinations.id, created.id));
    expect(row.frequency).toBe("daily");
    expect(row.config).toEqual({ type: "email_notify", to: ["ops@example.com"] });
  });
});

describe("rotateWebhookSecret", () => {
  it("returns a different whsec_ secret; the old one no longer verifies a signed test body", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const { url, captured, resolveUrl } = await startReceiver();
    const created = await createDestination({ type: "user", id: user.id }, formId, { type: "webhook", url, events: ["response.submitted"], profile: "den" });
    if ("error" in created) throw new Error(created.error);

    const rotated = await rotateWebhookSecret(user, formId, created.id);
    if ("error" in rotated) throw new Error(rotated.error);
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(rotated.secret).not.toBe(created.secret);
    const [row] = await db.select().from(destinations).where(eq(destinations.id, created.id));
    expect(decryptSecret(webhookConfig(row).secretEnc)).toBe(rotated.secret);
    expect(await auditsFor("destination.rotate_secret")).toHaveLength(1);

    const test = await sendTestDestination({ type: "user", id: user.id }, formId, created.id, { resolveUrl });
    expect(test).toEqual({ statusCode: 200 });
    expect(captured).toHaveLength(1);
    const signed = (body: string, secret: string): string => "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex");
    expect(captured[0].headers["x-codefox-signature"]).toBe(signed(captured[0].body, rotated.secret));
    expect(captured[0].headers["x-codefox-signature"]).not.toBe(signed(captured[0].body, created.secret!));
  });
});

describe("listDestinationsWithStats", () => {
  it("counts delivered and failed+dead inside the 24h window only", async () => {
    const formId = await seedForm();
    const responseId = await seedResponse(formId);
    const destId = await insertWebhookDestination(formId);

    await insertDelivery(destId, responseId, "delivered");
    await insertDelivery(destId, responseId, "delivered");
    await insertDelivery(destId, responseId, "delivered");
    await insertDelivery(destId, responseId, "failed");
    await insertDelivery(destId, responseId, "dead");
    const stale = await insertDelivery(destId, responseId, "delivered");
    await sql`UPDATE deliveries SET created_at = created_at - interval '25 hours' WHERE id = ${stale}`;

    const stats = await listDestinationsWithStats(formId);
    expect(stats).toHaveLength(1);
    expect(stats[0].destination.id).toBe(destId);
    expect(stats[0].delivered24h).toBe(3);
    expect(stats[0].failed24h).toBe(2);
  });
});

describe("replayDelivery", () => {
  it("replays a dead delivery: new row with replay_of = the original id, pending job, audit", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const responseId = await seedResponse(formId);
    const destId = await insertWebhookDestination(formId);
    const deadId = await insertDelivery(destId, responseId, "dead");

    const result = await replayDelivery({ type: "user", id: user.id }, formId, deadId);
    if ("error" in result) throw new Error(result.error);
    expect(result.deliveryId).not.toBe(deadId);

    const [row] = await db.select().from(deliveries).where(eq(deliveries.id, result.deliveryId));
    expect(row).toMatchObject({ status: "pending", destinationId: destId, event: "response.submitted", responseId, recipientId: null, replayOf: deadId });

    const jobs = await sql`SELECT payload, status, idempotency_key, max_attempts FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "pending", idempotency_key: `delivery:${result.deliveryId}`, max_attempts: 8 });
    expect(jobs[0].payload).toEqual({ deliveryId: result.deliveryId });

    const audits = await auditsFor("delivery.replay");
    expect(audits).toHaveLength(1);
    expect(audits[0].targetId).toBe(result.deliveryId);
    expect(audits[0].meta).toEqual({ destinationId: destId, replayOf: deadId });
  });

  it("replay of a replay still stores the ROOT delivery id (ruling 4)", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const responseId = await seedResponse(formId);
    const destId = await insertWebhookDestination(formId);
    const rootId = await insertDelivery(destId, responseId, "failed");

    const first = await replayDelivery({ type: "user", id: user.id }, formId, rootId);
    if ("error" in first) throw new Error(first.error);
    await sql`UPDATE deliveries SET status = 'failed' WHERE id = ${first.deliveryId}`;

    const second = await replayDelivery({ type: "user", id: user.id }, formId, first.deliveryId);
    if ("error" in second) throw new Error(second.error);
    const [row] = await db.select().from(deliveries).where(eq(deliveries.id, second.deliveryId));
    expect(row.replayOf).toBe(rootId);
  });

  it("a pending delivery is not replayable", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const responseId = await seedResponse(formId);
    const destId = await insertWebhookDestination(formId);
    const pendingId = await insertDelivery(destId, responseId, "pending");

    expect(await replayDelivery({ type: "user", id: user.id }, formId, pendingId)).toEqual({ error: "not_replayable" });
    expect(await db.select().from(deliveries)).toHaveLength(1);
  });
});

describe("setDestinationEnabled", () => {
  it("turning a disabled destination on resends what failed while it was off, once, and leaves the rest", async () => {
    const user = await seedUser();
    const actor = { type: "user", id: user.id } as const;
    const formId = await seedForm();
    const responseId = await seedResponse(formId);
    const destId = await insertWebhookDestination(formId);
    const deadId = await insertDelivery(destId, responseId, "dead");
    const offId = await insertDelivery(destId, responseId, "failed");
    await sql`UPDATE deliveries SET last_error = 'destination disabled' WHERE id = ${offId}`;
    const goneId = await insertDelivery(destId, responseId, "failed");
    await sql`UPDATE deliveries SET last_error = 'receiver gone (410)' WHERE id = ${goneId}`;
    // A failure that was the response's, and a delivered one: neither is resent.
    const ownId = await insertDelivery(destId, responseId, "failed");
    await sql`UPDATE deliveries SET last_error = 'auto_reply_no_address' WHERE id = ${ownId}`;
    await insertDelivery(destId, responseId, "delivered");

    expect(await setDestinationEnabled(actor, formId, destId, false)).toEqual({ ok: true, requeued: 0 });
    expect(await setDestinationEnabled(actor, formId, destId, true)).toEqual({ ok: true, requeued: 3 });
    const replays = await db.select().from(deliveries).where(isNotNull(deliveries.replayOf));
    expect(new Set(replays.map((r) => r.replayOf))).toEqual(new Set([deadId, offId, goneId]));
    for (const r of replays) expect(r.status).toBe("pending");
    const jobs = await sql`SELECT payload->>'deliveryId' AS id FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(new Set(jobs.map((j) => j.id))).toEqual(new Set(replays.map((r) => r.id)));
    const audits = await auditsFor("destination.enable");
    expect(audits.at(-1)?.meta).toEqual({ enabled: true, requeued: 3 });

    // Enabling an enabled destination resends nothing; nor does a second off and on, while the replays stand.
    expect(await setDestinationEnabled(actor, formId, destId, true)).toEqual({ ok: true, requeued: 0 });
    await setDestinationEnabled(actor, formId, destId, false);
    expect(await setDestinationEnabled(actor, formId, destId, true)).toEqual({ ok: true, requeued: 0 });
    expect(await db.select().from(deliveries)).toHaveLength(8);
  });
});

describe("sendTestDestination", () => {
  it("posts a synthetic test envelope, writes NO delivery row, audits with the status code", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const { url, captured, resolveUrl } = await startReceiver();
    const created = await createDestination({ type: "user", id: user.id }, formId, { type: "webhook", url, events: ["response.submitted"], profile: "den" });
    if ("error" in created) throw new Error(created.error);

    const result = await sendTestDestination({ type: "user", id: user.id }, formId, created.id, { resolveUrl });
    expect(result).toEqual({ statusCode: 200 });

    expect(captured).toHaveLength(1);
    const envelope = JSON.parse(captured[0].body);
    expect(envelope).toMatchObject({ v: 1, source: "pampas", type: "test" });
    // CONTROLLER RULING: no published version → the synthetic envelope pins version 0.
    expect(envelope.form).toMatchObject({ id: formId, key: "contact", version: 0 });
    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    const expected = Object.fromEntries(sampleAnswersFor(form.workingDefinition).map((a) => [a.fieldKey, a.value]));
    expect(envelope.response.answers).toEqual(expected);
    expect(envelope.response.answers.email).toBe("test@example.com");

    // Ruling 10: synchronous, in-memory — zero delivery rows.
    expect(await db.select().from(deliveries)).toHaveLength(0);

    const audits = await auditsFor("destination.test");
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toEqual({ destinationId: created.id, statusCode: 200 });
  });

  it("a blocked URL is refused through the same guard path", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    const destId = await insertWebhookDestination(formId, "http://192.168.0.1/x");

    expect(await sendTestDestination({ type: "user", id: user.id }, formId, destId)).toEqual({ error: "webhook_url_blocked" });
    expect(await db.select().from(deliveries)).toHaveLength(0);
  });

  it("a routable endpoint nobody listens on maps to unreachable \u2014 no rows, no audit", async () => {
    const user = await seedUser();
    const formId = await seedForm();
    // Grab a port that is certainly closed: bind, read it, release it.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
    const { port } = probe.address() as AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    const destId = await insertWebhookDestination(formId, `http://203.0.113.9:${port}/hook`);

    const result = await sendTestDestination({ type: "user", id: user.id }, formId, destId, { resolveUrl: async () => [{ address: "127.0.0.1", family: 4 }] });
    expect(result).toEqual({ error: "unreachable" });
    expect(await db.select().from(deliveries)).toHaveLength(0);
    expect(await auditsFor("destination.test")).toHaveLength(0);
  });
});
