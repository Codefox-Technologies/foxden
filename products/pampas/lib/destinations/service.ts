import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod/v3";
import type { FormDefinition } from "@codefoxai/pampas-core";
import { type Actor, writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/bootstrap";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { db, type DbOrTx } from "@/lib/db/client";
import { deliveries, deliveryAttempts, type DestinationConfig, destinations, forms, formVersions } from "@/lib/db/schema";
import type { AnswerLine } from "@/lib/email/templates";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { answerText } from "@/lib/responses/answer-text";
import { isBareAddrSpec } from "./auto-reply";
import { type DeliveryContext, DESTINATION_DISABLED, RECEIVER_GONE } from "./deliver";
import { AUTO_REPLY_UNAVAILABLE, TEST_MODE_HELD } from "./enqueue";
import { deliverFennec, FennecNoEmail } from "./fennec";
import { defaultFennecMapping, FENNEC_LEAD_FIELDS as FENNEC_LEAD_FIELD_LIST } from "./fennec-fields";
import { assertOutboundUrl, OutboundBlockedError, type ResolvedAddress } from "./outbound";
import { getPairing } from "./pairing";
import { DeliveryHttpError, deliverWebhook } from "./webhook";

/**
 * Destination CRUD (spec §8): validation against the CURRENT working
 * definition, once-shown webhook secrets, replay, synchronous send-test,
 * and the 24 h stat counts the destination cards show. Every mutation
 * audits ids/scalars only; no read path ever returns `secretEnc` decrypted
 * or a secret after its single reveal.
 */

export type Destination = typeof destinations.$inferSelect;
export type Delivery = typeof deliveries.$inferSelect;
export type DeliveryAttempt = typeof deliveryAttempts.$inferSelect;

/** The five subscribable webhook events — `test` is synthetic and never stored. */
const WEBHOOK_EVENTS = ["response.submitted", "response.edited", "response.deleted", "recipient.opened", "recipient.started"] as const;

/** The Fennec lead fields a mapping may bind — shared with the renderer and the dialog. */
const FENNEC_LEAD_FIELDS = new Set<string>(FENNEC_LEAD_FIELD_LIST);

const bareAddr = z.string().refine(isBareAddrSpec, "must be a bare addr-spec");

// `.strict()` everywhere: unknown keys are refused, so `secretEnc` can never
// ride in from input — the webhook secret exists only via mint/rotate.
const inputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("email_notify"),
    to: z.array(bareAddr).min(1).max(10),
    subject: z.string().max(200).optional(),
    replyToFieldId: z.string().optional(),
    // Only email_notify digests — the other branches' .strict() refuses the key.
    frequency: z.enum(["immediate", "hourly", "daily"]).default("immediate"),
  }).strict(),
  z.object({
    type: z.literal("auto_reply"),
    emailFieldId: z.string(),
    includeAnswers: z.boolean(),
    includeRightsLink: z.boolean(),
  }).strict(),
  z.object({
    type: z.literal("webhook"),
    url: z.string(),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
    profile: z.enum(["den", "standard"]).default("standard"),
  }).strict(),
  z.object({
    type: z.literal("fennec"),
    mapping: z.record(z.string()),
  }).strict(),
]);

type ParsedInput = z.infer<typeof inputSchema>;

/** Parse + cross-check `input` against the form's current working definition. */
async function validateInput(definition: FormDefinition, input: unknown): Promise<{ input: ParsedInput } | { error: string }> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { error: "invalid" };
  const p = parsed.data;
  const emailFieldIds = new Set(definition.fields.filter((f) => f.type === "email").map((f) => f.id));
  switch (p.type) {
    case "email_notify":
      if (p.replyToFieldId !== undefined && !emailFieldIds.has(p.replyToFieldId)) return { error: "invalid" };
      break;
    case "auto_reply":
      if (!emailFieldIds.has(p.emailFieldId)) return { error: "invalid" };
      break;
    case "webhook":
      try {
        await assertOutboundUrl(p.url);
      } catch (caught) {
        if (caught instanceof OutboundBlockedError) return { error: "webhook_url_blocked" };
        throw caught;
      }
      break;
    case "fennec": {
      const fieldKeys = new Set(definition.fields.map((f) => f.key));
      for (const [lead, fieldKey] of Object.entries(p.mapping)) {
        if (!FENNEC_LEAD_FIELDS.has(lead) || !fieldKeys.has(fieldKey)) return { error: "invalid" };
      }
      if (!(await getPairing("fennec"))) return { error: "pairing_required" };
      // Fennec files a lead by its email: a mapping without one saves, then
      // every delivery fails as fennec_no_email. Refuse it here instead.
      if (!p.mapping.email) return { error: "fennec_email_required" };
      break;
    }
  }
  return { input: p };
}

async function destinationForForm(formId: string, destinationId: string): Promise<{ form: typeof forms.$inferSelect; destination: Destination } | null> {
  const [row] = await db
    .select({ form: forms, destination: destinations })
    .from(destinations)
    .innerJoin(forms, eq(destinations.formId, forms.id))
    .where(and(eq(destinations.id, destinationId), eq(destinations.formId, formId)))
    .limit(1);
  return row ?? null;
}

/** §8's card counts: one grouped query over the last 24 h; failed counts `failed` + `dead`. */
export async function listDestinationsWithStats(formId: string): Promise<Array<{ destination: Destination; delivered24h: number; failed24h: number }>> {
  const dests = await db.select().from(destinations).where(eq(destinations.formId, formId)).orderBy(asc(destinations.createdAt), asc(destinations.id));
  if (dests.length === 0) return [];
  const stats = await db
    .select({
      destinationId: deliveries.destinationId,
      delivered: sql<number>`count(*) filter (where ${deliveries.status} = 'delivered')::int`,
      failed: sql<number>`count(*) filter (where ${deliveries.status} in ('failed', 'dead'))::int`,
    })
    .from(deliveries)
    .where(and(inArray(deliveries.destinationId, dests.map((d) => d.id)), sql`${deliveries.createdAt} > now() - interval '24 hours'`))
    .groupBy(deliveries.destinationId);
  const byId = new Map(stats.map((s) => [s.destinationId, s]));
  return dests.map((destination) => ({
    destination,
    delivered24h: byId.get(destination.id)?.delivered ?? 0,
    failed24h: byId.get(destination.id)?.failed ?? 0,
  }));
}

/** A new Fennec destination named with no mapping (`{}`, or none) starts from the form's own fields (`defaultFennecMapping`). */
function withDefaultMapping(definition: FormDefinition, input: unknown): unknown {
  if (typeof input !== "object" || input === null || (input as { type?: unknown }).type !== "fennec") return input;
  const mapping = (input as { mapping?: unknown }).mapping;
  if (mapping !== undefined && (typeof mapping !== "object" || mapping === null || Object.keys(mapping).length > 0)) return input;
  return { ...input, mapping: defaultFennecMapping(definition.fields) };
}

export async function createDestination(actor: Actor, formId: string, input: unknown): Promise<{ id: string; secret?: string } | { error: string }> {
  const [form] = await db.select().from(forms).where(eq(forms.id, formId)).limit(1);
  if (!form) return { error: "not_found" };
  const checked = await validateInput(form.workingDefinition, withDefaultMapping(form.workingDefinition, input));
  if ("error" in checked) return checked;
  const parsed = checked.input;

  const id = newId("dst");
  let secret: string | undefined;
  let config: DestinationConfig;
  let frequency = "immediate";
  if (parsed.type === "webhook") {
    secret = `whsec_${newToken()}`;
    config = { type: "webhook", url: parsed.url, events: [...parsed.events], profile: parsed.profile, secretEnc: encryptSecret(secret) };
  } else if (parsed.type === "email_notify") {
    // frequency is a COLUMN (the digest sweep scans it) — never config jsonb.
    const { frequency: freq, ...rest } = parsed;
    config = rest;
    frequency = freq;
  } else {
    config = parsed;
  }
  await db.transaction(async (tx) => {
    await tx.insert(destinations).values({ id, formId, type: parsed.type, config, frequency });
    await writeAudit(tx, { actor, action: "destination.create", targetType: "destination", targetId: id, meta: { formId, type: parsed.type } });
  });
  // The plaintext secret leaves this function exactly once — it is never readable again.
  return secret === undefined ? { id } : { id, secret };
}

/** `actor` is the audit attribution — the dashboard passes `{ type: "user", id }`, the API surfaces their key actor (plan 9 ruling 10). */
export async function updateDestination(actor: Actor, formId: string, destinationId: string, input: unknown): Promise<{ ok: true } | { error: string }> {
  const found = await destinationForForm(formId, destinationId);
  if (!found) return { error: "not_found" };
  const checked = await validateInput(found.form.workingDefinition, input);
  if ("error" in checked) return checked;
  const parsed = checked.input;
  const existing = found.destination.config;
  if (parsed.type !== existing.type) return { error: "invalid" };

  let config: DestinationConfig;
  let frequency: string | undefined;
  if (parsed.type === "webhook") {
    if (existing.type !== "webhook") return { error: "invalid" }; // unreachable — narrows for TS
    config = { type: "webhook", url: parsed.url, events: [...parsed.events], profile: parsed.profile, secretEnc: existing.secretEnc };
  } else if (parsed.type === "email_notify") {
    const { frequency: freq, ...rest } = parsed;
    config = rest;
    frequency = freq;
  } else {
    config = parsed;
  }
  await db.transaction(async (tx) => {
    // Ruling 7: an edit resets the failure backoff — "until edited".
    await tx
      .update(destinations)
      .set({ config, ...(frequency === undefined ? {} : { frequency }), consecutiveFailures: 0, disabledReason: null, updatedAt: new Date() })
      .where(eq(destinations.id, destinationId));
    await writeAudit(tx, { actor, action: "destination.update", targetType: "destination", targetId: destinationId, meta: { formId, destinationId } });
  });
  return { ok: true };
}

export async function rotateWebhookSecret(user: User, formId: string, destinationId: string): Promise<{ secret: string } | { error: string }> {
  const found = await destinationForForm(formId, destinationId);
  if (!found) return { error: "not_found" };
  const config = found.destination.config;
  if (config.type !== "webhook") return { error: "invalid" };

  const secret = `whsec_${newToken()}`;
  await db.transaction(async (tx) => {
    await tx
      .update(destinations)
      .set({ config: { ...config, secretEnc: encryptSecret(secret) }, consecutiveFailures: 0, disabledReason: null, updatedAt: new Date() })
      .where(eq(destinations.id, destinationId));
    await writeAudit(tx, { actor: { type: "user", id: user.id }, action: "destination.rotate_secret", targetType: "destination", targetId: destinationId });
  });
  // Shown once, exactly like create; the old secret is gone for good.
  return { secret };
}

/** `actor` is the audit attribution — the dashboard passes `{ type: "user", id }`, the API surfaces their key actor (plan 9 ruling 10). */
export async function setDestinationEnabled(actor: Actor, formId: string, destinationId: string, enabled: boolean): Promise<{ ok: true; requeued: number } | { error: string }> {
  const found = await destinationForForm(formId, destinationId);
  if (!found) return { error: "not_found" };
  const requeued = await db.transaction(async (tx) => {
    await tx
      .update(destinations)
      // Ruling 7: re-enabling gives the destination a clean slate.
      .set(enabled ? { enabled, consecutiveFailures: 0, disabledReason: null, updatedAt: new Date() } : { enabled, updatedAt: new Date() })
      .where(eq(destinations.id, destinationId));
    const count = enabled && !found.destination.enabled ? await resendWhileOff(tx, destinationId) : 0;
    await writeAudit(tx, { actor, action: "destination.enable", targetType: "destination", targetId: destinationId, meta: { enabled, ...(count > 0 ? { requeued: count } : {}) } });
    return count;
  });
  return { ok: true, requeued };
}

/**
 * Turning a destination back on resends what it lost while it was off or
 * failing: deliveries that died out of retries, and those that failed because
 * it was off or its receiver said 410. Each goes out as a replay (same
 * envelope id, so a receiver that did get it dedupes), and only the newest of
 * a replay chain, so a second off and on never sends one twice. A failure that
 * was the response's (no address, no email, the hourly cap) is left alone: a
 * resend would fail the same way.
 */
async function resendWhileOff(tx: DbOrTx, destinationId: string): Promise<number> {
  const rows = await tx
    .select({ id: deliveries.id, event: deliveries.event, responseId: deliveries.responseId, recipientId: deliveries.recipientId, replayOf: deliveries.replayOf })
    .from(deliveries)
    .where(and(
      eq(deliveries.destinationId, destinationId),
      or(eq(deliveries.status, "dead"), and(eq(deliveries.status, "failed"), inArray(deliveries.lastError, [DESTINATION_DISABLED, RECEIVER_GONE]))),
      sql`not exists (select 1 from deliveries later where later.destination_id = ${deliveries.destinationId} and coalesce(later.replay_of, later.id) = coalesce(${deliveries.replayOf}, ${deliveries.id}) and later.created_at > ${deliveries.createdAt})`,
    ));
  for (const row of rows) {
    const id = newId("dlv");
    await tx.insert(deliveries).values({ id, destinationId, event: row.event, responseId: row.responseId, recipientId: row.recipientId, replayOf: row.replayOf ?? row.id });
    await enqueueJob(tx, "delivery.run", { deliveryId: id }, { idempotencyKey: `delivery:${id}`, maxAttempts: 8 });
  }
  return rows.length;
}

export async function deleteDestination(actor: Actor, formId: string, destinationId: string): Promise<{ ok: true } | { error: string }> {
  const found = await destinationForForm(formId, destinationId);
  if (!found) return { error: "not_found" };
  await db.transaction(async (tx) => {
    await tx.delete(destinations).where(eq(destinations.id, destinationId)); // deliveries + attempts cascade
    await writeAudit(tx, { actor, action: "destination.delete", targetType: "destination", targetId: destinationId });
  });
  return { ok: true };
}

/** Attempts of the given deliveries, oldest first, grouped by delivery id. */
async function attemptsByDelivery(deliveryIds: string[]): Promise<Map<string, DeliveryAttempt[]>> {
  const byDelivery = new Map<string, DeliveryAttempt[]>();
  if (deliveryIds.length === 0) return byDelivery;
  const attempts = await db
    .select()
    .from(deliveryAttempts)
    .where(inArray(deliveryAttempts.deliveryId, deliveryIds))
    .orderBy(asc(deliveryAttempts.at));
  for (const attempt of attempts) {
    const list = byDelivery.get(attempt.deliveryId);
    if (list) list.push(attempt);
    else byDelivery.set(attempt.deliveryId, [attempt]);
  }
  return byDelivery;
}

/** Delivery log, newest first; attempts ride as stored (redacted/scrubbed at write). */
export async function listDeliveryLog(formId: string, destinationId: string, limit = 50): Promise<Array<{ delivery: Delivery; attempts: DeliveryAttempt[] }>> {
  const found = await destinationForForm(formId, destinationId);
  if (!found) return [];
  const rows = await db
    .select()
    .from(deliveries)
    .where(eq(deliveries.destinationId, destinationId))
    .orderBy(desc(deliveries.createdAt), desc(deliveries.id))
    .limit(limit);
  const byDelivery = await attemptsByDelivery(rows.map((r) => r.id));
  return rows.map((delivery) => ({ delivery, attempts: byDelivery.get(delivery.id) ?? [] }));
}

/**
 * The FORM-scoped delivery log across all of a form's destinations — lifted
 * from the /api/v1 deliveries route so REST and MCP share one query
 * (`listDeliveryLog` above stays destination-scoped, as the dashboard uses
 * it). Keyset on (created_at, id) DESC at MILLISECOND precision (the forms
 * list's idiom: cursors round-trip through JS Dates while Postgres stores
 * microseconds — the id tiebreaks). Fetches `limit + 1` rows so the caller
 * decides truncation/nextCursor from the overflow row.
 */
export async function listFormDeliveryLog(
  formId: string,
  page: { limit: number; cursor: { k: string; id: string } | null; destinationId?: string },
): Promise<Array<{ delivery: Delivery; attempts: DeliveryAttempt[] }>> {
  const createdMs = sql`date_trunc('milliseconds', ${deliveries.createdAt})`;
  const rows = await db
    .select({ delivery: deliveries })
    .from(deliveries)
    .innerJoin(destinations, eq(deliveries.destinationId, destinations.id))
    .where(and(
      eq(destinations.formId, formId),
      // Optional narrowing to one destination (MCP's get_delivery_log), on the
      // same keyset — so one destination's log pages with a cursor too.
      page.destinationId ? eq(deliveries.destinationId, page.destinationId) : undefined,
      page.cursor ? sql`(${createdMs}, ${deliveries.id}) < (${page.cursor.k}::timestamptz, ${page.cursor.id})` : undefined,
    ))
    .orderBy(desc(createdMs), desc(deliveries.id))
    .limit(page.limit + 1);
  const byDelivery = await attemptsByDelivery(rows.map((r) => r.delivery.id));
  return rows.map(({ delivery }) => ({ delivery, attempts: byDelivery.get(delivery.id) ?? [] }));
}

const REPLAYABLE = new Set(["delivered", "failed", "dead", "cancelled"]);

export async function replayDelivery(actor: Actor, formId: string, deliveryId: string): Promise<{ deliveryId: string } | { error: "not_replayable" }> {
  const [row] = await db
    .select({ delivery: deliveries })
    .from(deliveries)
    .innerJoin(destinations, eq(deliveries.destinationId, destinations.id))
    .where(and(eq(deliveries.id, deliveryId), eq(destinations.formId, formId)))
    .limit(1);
  if (!row || !REPLAYABLE.has(row.delivery.status)) return { error: "not_replayable" };
  // §8's gate or test mode held it back: a replay would skip the hold and send it anyway.
  if (row.delivery.lastError === AUTO_REPLY_UNAVAILABLE || row.delivery.lastError === TEST_MODE_HELD) return { error: "not_replayable" };
  const source = row.delivery;

  // Ruling 4: replayOf always stores the ROOT delivery id, so receivers
  // dedupe every replay of a replay onto one stable envelope id.
  const replayOf = source.replayOf ?? source.id;
  const id = newId("dlv");
  await db.transaction(async (tx) => {
    await tx.insert(deliveries).values({ id, destinationId: source.destinationId, event: source.event, responseId: source.responseId, recipientId: source.recipientId, replayOf });
    await enqueueJob(tx, "delivery.run", { deliveryId: id }, { idempotencyKey: `delivery:${id}`, maxAttempts: 8 });
    await writeAudit(tx, { actor, action: "delivery.replay", targetType: "delivery", targetId: id, meta: { destinationId: source.destinationId, replayOf } });
  });
  return { deliveryId: id };
}

/**
 * One synthetic answer per answerable field of the definition (statements
 * and sections carry no answers). Exported so tests can pin the envelope's
 * `answers` to exactly this shape.
 */
export function sampleAnswersFor(definition: FormDefinition): AnswerLine[] {
  const lines: AnswerLine[] = [];
  for (const field of definition.fields) {
    if (field.type === "statement" || field.type === "section") continue;
    let value: unknown;
    if (field.type === "email") value = "test@example.com";
    else if (field.type === "number" || field.type === "rating" || field.type === "opinion_scale") value = 1;
    else if (field.options && field.options.length > 0)
      value = field.type === "multi_select" || field.type === "ranking" ? [field.options[0].id] : field.options[0].id;
    else if (field.type === "date") value = "2026-01-01";
    else value = "Sample answer";
    lines.push({ fieldId: field.id, fieldKey: field.key, value, text: answerText(field, value) });
  }
  return lines;
}

/**
 * Synchronous send-test (ruling 10): webhook/fennec only, a synthetic
 * in-memory context over the CURRENT working definition, NO delivery row.
 * The call rides the exact same guard + deliverer path as a real delivery;
 * `resolveUrl` is the deliverers' injectable resolver seam for tests.
 */
export async function sendTestDestination(
  actor: Actor,
  formId: string,
  destinationId: string,
  opts: { resolveUrl?: (url: string) => Promise<ResolvedAddress[]> } = {},
): Promise<{ statusCode: number } | { error: string }> {
  const found = await destinationForForm(formId, destinationId);
  if (!found) return { error: "not_found" };
  const { form, destination } = found;
  const config = destination.config;
  if (config.type !== "webhook" && config.type !== "fennec") return { error: "not_testable" };
  if (config.type === "fennec" && !(await getPairing("fennec"))) return { error: "pairing_required" };

  // Controller ruling: the synthetic envelope pins the published version's
  // number when one exists, else 0 — under the sentinel id "ver_test".
  let versionNumber = 0;
  if (form.publishedVersionId) {
    const [version] = await db.select({ number: formVersions.number }).from(formVersions).where(eq(formVersions.id, form.publishedVersionId)).limit(1);
    versionNumber = version?.number ?? 0;
  }

  const now = new Date();
  const ctx: DeliveryContext = {
    delivery: { id: "dlv_test", destinationId: destination.id, event: "test", responseId: null, recipientId: null, status: "pending", attempts: 0, lastStatusCode: null, lastError: null, payloadHash: null, replayOf: null, createdAt: now, updatedAt: now },
    destination,
    form,
    definition: form.workingDefinition,
    version: { id: "ver_test", number: versionNumber },
    response: { id: "rsp_test", formId: form.id, versionId: "ver_test", recipientId: null, status: "submitted", resumeTokenHash: "rsp_test", rightsTokenHash: null, verifiedEmail: null, verifiedAt: null, hidden: {}, utm: {}, meta: {}, currentPage: null, suspectedSpam: false, spamReasons: [], startedAt: now, updatedAt: now, submittedAt: now, editedAt: null, deletedAt: null, testMode: false, rightsRotation: 0 },
    answers: sampleAnswersFor(form.workingDefinition),
  };

  let statusCode: number;
  try {
    const result = config.type === "webhook"
      ? await deliverWebhook(ctx, config, { resolveUrl: opts.resolveUrl, now })
      : await deliverFennec(ctx, config, { resolveUrl: opts.resolveUrl, now });
    statusCode = result.detail.statusCode ?? 0;
  } catch (caught) {
    if (caught instanceof OutboundBlockedError) return { error: "webhook_url_blocked" };
    if (caught instanceof FennecNoEmail) return { error: "fennec_no_email" };
    if (caught instanceof DeliveryHttpError) statusCode = caught.detail.statusCode ?? 0;
    // ECONNREFUSED / timeout — the likeliest real outcome of a test button.
    // No status code exists, so (like the refusals above) no audit is written.
    else return { error: "unreachable" };
  }
  await writeAudit(db, { actor, action: "destination.test", targetType: "destination", targetId: destinationId, meta: { destinationId, statusCode } });
  return { statusCode };
}
