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
import { MAIL_OFF } from "@/lib/email/transport";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { answerText } from "@/lib/responses/answer-text";
import { isBareAddrSpec } from "./auto-reply";
import { type DeliveryContext, DESTINATION_DISABLED, RECEIVER_GONE } from "./deliver";
import { AUTO_REPLY_UNAVAILABLE, TEST_MODE_HELD } from "./enqueue";
import { deliverFennec, FennecNoContact } from "./fennec";
import { PAMPAS_GROWTH_MAX_FIELDS } from "@codefox/shared/contracts/pampas-growth.ts";
import { growthPeer } from "./growth";
import { pairGrowthSurvey } from "./growth-survey";
import { users } from "@/lib/db/schema";
import { sechuraBoard, sechuraPeer } from "./sechura";
import { autoMatch, matchProblem } from "./sechura-match";
import { defaultFennecMapping, FENNEC_LEAD_FIELDS as FENNEC_LEAD_FIELD_LIST } from "./fennec-fields";
import { assertOutboundUrl, OutboundBlockedError, type ResolvedAddress } from "./outbound";
import { getPairing } from "./pairing";
import { DeliveryHttpError, deliverWebhook } from "./webhook";

/**
 * Every mutation audits ids and scalars only; no read path returns `secretEnc` decrypted, or a secret after
 * its single reveal.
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
    onlyWhenAsked: z.boolean().optional(),
  }).strict(),
  z.object({
    type: z.literal("growth"),
    growthFormKey: z.string().regex(/^[a-z0-9]{6,20}$/),
    emailFieldId: z.string(),
    consentFieldId: z.string(),
    // The names and company, and `attr:<key>` for a Growth attribute (the contract's own key shape).
    mapping: z.record(z.string().regex(/^(first_name|last_name|company|attr:[a-z][a-z0-9_]{0,59})$/), z.string()).optional(),
    // A multi_select that lets a person choose topics: option id to Growth's topic id.
    topics: z.object({ fieldId: z.string(), map: z.record(z.string().min(1).max(64), z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/)) }).strict().optional(),
  }).strict(),
  // Growth's round B: this form as a longer Growth survey (`./growth-survey.ts`).
  z.object({
    type: z.literal("growth_survey"),
    growthSurveyKey: z.string().regex(/^[a-z0-9]{6,20}$/),
  }).strict(),
  // A Sechura board (`./sechura.ts`). `connectedBy` and the board's name are never taken from input: the service fills
  // them from the person saving and from Sechura's answer (`connectSechura`). No mapping at all means "match it for me".
  z.object({
    type: z.literal("sechura"),
    boardId: z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/),
    titleFieldKey: z.string().max(100).optional(),
    mapping: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), z.string().max(100)).optional(),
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
      // Fennec files a lead by its email or its phone number: a mapping with
      // neither saves, then every delivery fails. Refuse it here instead.
      if (!p.mapping.email && !p.mapping.phone) return { error: "fennec_email_required" };
      break;
    }
    case "growth": {
      // The agreement is a yes/no field (its label is the words agreed to); the address an email field; the rest
      // fields of this form. Growth must be linked.
      const byId = new Map(definition.fields.map((f) => [f.id, f]));
      if (!emailFieldIds.has(p.emailFieldId)) return { error: "invalid" };
      if (byId.get(p.consentFieldId)?.type !== "yes_no") return { error: "growth_consent_yes_no" };
      for (const fieldId of Object.values(p.mapping ?? {})) if (fieldId && !byId.has(fieldId)) return { error: "invalid" };
      // The contract takes at most eight fields beyond the address: names, company and attributes together.
      if (Object.keys(p.mapping ?? {}).length > PAMPAS_GROWTH_MAX_FIELDS) return { error: "invalid" };
      if (p.topics) {
        const topicField = byId.get(p.topics.fieldId);
        const optionIds = new Set((topicField?.options ?? []).map((o) => o.id));
        if (topicField?.type !== "multi_select" || Object.keys(p.topics.map).some((optionId) => !optionIds.has(optionId))) return { error: "invalid" };
      }
      if (!growthPeer()) return { error: "growth_not_linked" };
      break;
    }
    case "growth_survey":
      if (!growthPeer()) return { error: "growth_not_linked" };
      break;
    case "sechura":
      // The board, its fields and who may connect it are Sechura's to say: `connectSechura`, as the person saving.
      if (!sechuraPeer()) return { error: "sechura_not_linked" };
      break;
  }
  return { input: p };
}

/**
 * Sechura is asked as the person saving, so a board they cannot add records to is refused exactly like one that is
 * not there. Only a signed-in person can be `connectedBy`; a key or an agent names nobody.
 */
async function connectSechura(
  actor: Actor,
  definition: FormDefinition,
  input: Extract<ParsedInput, { type: "sechura" }>,
): Promise<{ config: Extract<DestinationConfig, { type: "sechura" }> } | { error: string }> {
  if (actor.type !== "user" || !actor.id) return { error: "sechura_needs_person" };
  const [person] = await db.select({ email: users.email, kind: users.kind }).from(users).where(eq(users.id, actor.id)).limit(1);
  if (!person || person.kind !== "person") return { error: "sechura_needs_person" };
  const board = await sechuraBoard(person.email, input.boardId);
  if (!board) return { error: "sechura_not_linked" };
  if (board.state !== "found")
    return { error: board.state === "unreachable" ? "sechura_unavailable" : board.state === "no_access" ? "sechura_viewer_no_access" : "sechura_board_unavailable" };
  if (board.blocked.length > 0) return { error: "sechura_board_blocked" };
  const questions = definition.fields.map((f) => ({ key: f.key, label: f.label, type: f.type }));
  const matches = input.mapping === undefined ? autoMatch(board.fields, questions) : { mapping: input.mapping, titleFieldKey: input.titleFieldKey };
  const problem = matchProblem(board.fields, questions, matches);
  if (problem) return { error: problem };
  return {
    config: {
      type: "sechura",
      boardId: board.board.id,
      boardName: board.board.name,
      connectedBy: person.email.trim().toLowerCase(),
      ...(matches.titleFieldKey ? { titleFieldKey: matches.titleFieldKey } : {}),
      mapping: matches.mapping,
    },
  };
}

async function pairOnSave(form: typeof forms.$inferSelect, config: Extract<DestinationConfig, { type: "growth_survey" }>): Promise<{ error: string } | null> {
  if (!form.publishedVersionId) return null;
  const [version] = await db.select().from(formVersions).where(eq(formVersions.id, form.publishedVersionId)).limit(1);
  if (!version) return null;
  const paired = await pairGrowthSurvey({ key: form.key, name: form.name }, { number: version.number, definition: version.definition }, config);
  return paired.ok ? null : { error: paired.error };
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

/**
 * `notSent` is what this server held back although the destination is on (no captcha, no mail service), so "all
 * delivered" is never said of it.
 */
export async function listDestinationsWithStats(formId: string): Promise<Array<{ destination: Destination; delivered24h: number; failed24h: number; notSent24h: number }>> {
  const dests = await db.select().from(destinations).where(eq(destinations.formId, formId)).orderBy(asc(destinations.createdAt), asc(destinations.id));
  if (dests.length === 0) return [];
  const stats = await db
    .select({
      destinationId: deliveries.destinationId,
      delivered: sql<number>`count(*) filter (where ${deliveries.status} = 'delivered')::int`,
      failed: sql<number>`count(*) filter (where ${deliveries.status} in ('failed', 'dead'))::int`,
      notSent: sql<number>`count(*) filter (where ${deliveries.status} = 'cancelled' and ${deliveries.lastError} in (${AUTO_REPLY_UNAVAILABLE}, ${MAIL_OFF}))::int`,
    })
    .from(deliveries)
    .where(and(inArray(deliveries.destinationId, dests.map((d) => d.id)), sql`${deliveries.createdAt} > now() - interval '24 hours'`))
    .groupBy(deliveries.destinationId);
  const byId = new Map(stats.map((s) => [s.destinationId, s]));
  return dests.map((destination) => ({
    destination,
    delivered24h: byId.get(destination.id)?.delivered ?? 0,
    failed24h: byId.get(destination.id)?.failed ?? 0,
    notSent24h: byId.get(destination.id)?.notSent ?? 0,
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
  } else if (parsed.type === "sechura") {
    const connected = await connectSechura(actor, form.workingDefinition, parsed);
    if ("error" in connected) return connected;
    config = connected.config;
  } else {
    config = parsed;
  }
  if (config.type === "growth_survey") {
    const refused = await pairOnSave(form, config);
    if (refused) return refused;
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
  } else if (parsed.type === "fennec" && existing.type === "fennec" && parsed.onlyWhenAsked === undefined) {
    // An edit of the mapping alone must not start sending every response.
    config = { ...parsed, ...(existing.onlyWhenAsked ? { onlyWhenAsked: true } : {}) };
  } else if (parsed.type === "sechura") {
    // Whoever saves it connects it: they must be able to add records to the board themselves.
    const connected = await connectSechura(actor, found.form.workingDefinition, parsed);
    if ("error" in connected) return connected;
    config = connected.config;
  } else {
    config = parsed;
  }
  if (config.type === "growth_survey") {
    const refused = await pairOnSave(found.form, config);
    if (refused) return refused;
  }
  await db.transaction(async (tx) => {
    // Ruling 7: an edit resets the failure backoff — "until edited".
    await tx
      .update(destinations)
      .set({ config, ...(frequency === undefined ? {} : { frequency }), consecutiveFailures: 0, disabledReason: null, updatedAt: new Date() })
      .where(eq(destinations.id, destinationId));
    // The digest sweep reads digest destinations only, so what was waiting for the next digest goes out now, one email each.
    if (frequency === "immediate" && found.destination.frequency !== "immediate") {
      const waiting = await tx
        .select({ id: deliveries.id })
        .from(deliveries)
        .where(and(eq(deliveries.destinationId, destinationId), inArray(deliveries.status, ["pending", "failed"])));
      for (const { id } of waiting) {
        await enqueueJob(tx, "delivery.run", { deliveryId: id }, { idempotencyKey: `delivery:${id}`, maxAttempts: 8 });
      }
    }
    await writeAudit(tx, { actor, action: "destination.update", targetType: "destination", targetId: destinationId, meta: { formId, destinationId } });
  });
  return { ok: true };
}

/** The form's row is locked, so two people pressing at once make one destination. */
export async function setFennecLeads(actor: Actor, formId: string, when: "every" | "asked"): Promise<{ ok: true } | { error: string }> {
  if (!(await getPairing("fennec"))) return { error: "pairing_required" };
  return db.transaction(async (tx) => {
    const [form] = await tx.select().from(forms).where(eq(forms.id, formId)).limit(1).for("update");
    if (!form) return { error: "not_found" };
    const existing = await fennecDestination(formId, tx);
    if (!existing) {
      const mapping = defaultFennecMapping(form.workingDefinition.fields);
      if (!mapping.email && !mapping.phone) return { error: "fennec_email_required" };
      const id = newId("dst");
      const config: DestinationConfig = { type: "fennec", mapping, ...(when === "asked" ? { onlyWhenAsked: true } : {}) };
      await tx.insert(destinations).values({ id, formId, type: "fennec", config });
      await writeAudit(tx, { actor, action: "destination.create", targetType: "destination", targetId: id, meta: { formId, type: "fennec" } });
      return { ok: true };
    }
    const alreadySo = existing.destination.enabled && (when === "asked" || !existing.config.onlyWhenAsked);
    if (alreadySo) return { ok: true };
    const { onlyWhenAsked: _was, ...rest } = existing.config;
    await tx
      .update(destinations)
      .set({ config: { ...rest, ...(when === "asked" ? { onlyWhenAsked: true } : {}) }, enabled: true, consecutiveFailures: 0, disabledReason: null, updatedAt: new Date() })
      .where(eq(destinations.id, existing.destination.id));
    await writeAudit(tx, { actor, action: "destination.update", targetType: "destination", targetId: existing.destination.id, meta: { formId, destinationId: existing.destination.id } });
    return { ok: true };
  });
}

/** The form's Fennec destination, the oldest when somebody added two, or null. */
export async function fennecDestination(formId: string, tx: DbOrTx = db): Promise<{ destination: Destination; config: Extract<DestinationConfig, { type: "fennec" }> } | null> {
  const [destination] = await tx
    .select()
    .from(destinations)
    .where(and(eq(destinations.formId, formId), eq(destinations.type, "fennec")))
    .orderBy(asc(destinations.createdAt), asc(destinations.id))
    .limit(1);
  return destination?.config.type === "fennec" ? { destination, config: destination.config } : null;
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
 * Each goes as a replay with the same envelope id, so a receiver that did get it dedupes, and only the newest of a
 * replay chain, so a second off and on never sends one twice. A failure that was the response's (no address, the
 * hourly cap) is left alone.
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

/** Keyset at millisecond precision, because cursors round-trip through JS Dates while Postgres stores microseconds. */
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
    if (caught instanceof FennecNoContact) return { error: "fennec_no_email" };
    if (caught instanceof DeliveryHttpError) statusCode = caught.detail.statusCode ?? 0;
    // ECONNREFUSED / timeout — the likeliest real outcome of a test button.
    // No status code exists, so (like the refusals above) no audit is written.
    else return { error: "unreachable" };
  }
  await writeAudit(db, { actor, action: "destination.test", targetType: "destination", targetId: destinationId, meta: { destinationId, statusCode } });
  return { statusCode };
}
