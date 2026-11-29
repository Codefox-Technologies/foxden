import { and, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { admissions } from "@/lib/db/schema/engine";
import { commands } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox, observations, rawPayloads } from "@/lib/db/schema/observations";
import { hasPrefix, newId } from "@/lib/ids";
import type { DriverId, EachItem } from "@/lib/driver/types";
import { originatesUnder, UNBOUND_ORIGINATION_GRACE_SECONDS } from "./call-status";

/**
 * Conference (media session) intake, provider-neutral (driver slice 1; moved
 * out of `lib/driver/twilio/conference-observation.ts`, now its Twilio
 * reader). The driver reads its form into these neutral fields; attribution
 * to our commands, bindings and admissions is the same for every driver.
 */
export interface MemberLeftReason {
  /** Whether the member left because of our own API update (the max-wait redirect taking effect), a hang-up, or neither. */
  reasonClass: "api-redirect" | "hung-up" | "other" | "unknown";
  /** The provider's raw value, kept only as the evidence label. */
  providerReason: string | null;
}
export interface ConferenceFields {
  scope: string;
  /** The provider's id for the conference. */
  session: string;
  /** The neutral observation type: `session.started`, `member.joined`, `member.left`, … */
  type: string;
  /** The member's call id; null on a session-level event. */
  call: string | null;
  label: string | null;
  sequence: number | null;
  /** The conference's friendly name — the `med_` our committed document named it. */
  friendly: string | null;
  providerTime: Date | null;
  /** Present on `member.left` only. */
  leftReason?: MemberLeftReason;
}
export interface ConferenceReader {
  driver: DriverId;
  /** Throws on a malformed callback (quarantined), including a member event that names no call. */
  read(p: URLSearchParams): ConferenceFields;
  stableKey(p: URLSearchParams): string | null;
  ours(fields: ConferenceFields, p: URLSearchParams): boolean;
}

async function quarantine(tx: Tx, inboxId: bigint, rawId: string, reason: string) {
  await tx.update(observationInbox).set({ state: "quarantined", appliedAt: null }).where(eq(observationInbox.id, inboxId));
  await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition: { state: "quarantined", reason } })}::jsonb` }).where(eq(rawPayloads.id, rawId));
}

/** OB-1/OBS-25: the receipt has already committed. Normalization and occurrence
 * assignment are recoverable, serialized and atomic; no engine state is applied.
 * Provider scope/identity remain in adapter bindings and the erasable receipt. */
export async function normalizeConference(reader: ConferenceReader, inboxId: bigint): Promise<void> {
  const [input] = await db.select({ inbox: observationInbox, raw: rawPayloads }).from(observationInbox)
    .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef)).where(eq(observationInbox.id, inboxId));
  if (!input || input.inbox.state !== "pending" || input.inbox.signatureVerified !== "yes" || input.raw.driver !== reader.driver) return;
  const body = input.raw.body;
  const p = new URLSearchParams(typeof body?.bytes === "string" ? Buffer.from(body.bytes, "base64").toString("utf8") : "");
  let f: ConferenceFields;
  try {
    if (input.raw.erasedAt || !String(body?.contentType).startsWith("application/x-www-form-urlencoded")) throw new Error("missing_form_evidence");
    f = reader.read(p);
  } catch {
    await db.transaction(async tx => {
      const [row] = await tx.select().from(observationInbox).where(eq(observationInbox.id, inboxId)).for("update");
      if (row?.state === "pending") await quarantine(tx, row.id, row.rawPayloadRef, "malformed_conference_callback");
    });
    return;
  }
  const stableKey = reader.stableKey(p), driver = reader.driver, ours = reader.ours(f, p), friendly = f.friendly;
  await db.transaction(async tx => {
    // One lock owns both the provider conference binding and its occurrence
    // keys. It also lets a retry finish normalization after a receiver crash.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${driver}/conference/${f.scope}/${f.session}`}, 0))`);
    const [receipt] = await tx.select().from(observationInbox).where(eq(observationInbox.id, inboxId)).for("update");
    if (receipt?.state !== "pending") return;
    if ((await tx.select({ id: observations.id }).from(observations).where(eq(observations.inboxId, inboxId)).limit(1)).length) return;
    if (stableKey) {
      const [canonical] = await tx.select().from(observationInbox).where(and(eq(observationInbox.stableKey, stableKey), eq(observationInbox.signatureVerified, "yes"))).limit(1);
      if (canonical && canonical.id !== inboxId) {
        // Every delivery retains its own raw receipt. A duplicate has no new
        // observation and no pending work; it links to the logical occurrence.
        await tx.update(observationInbox).set({ state: "refused" }).where(eq(observationInbox.id, inboxId));
        await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ stableKey, duplicateOf: String(canonical.id), disposition: { state: "refused", reason: "duplicate_occurrence" } })}::jsonb` }).where(eq(rawPayloads.id, receipt.rawPayloadRef));
        return;
      }
      await tx.update(observationInbox).set({ stableKey }).where(eq(observationInbox.id, inboxId));
      await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ stableKey })}::jsonb` }).where(eq(rawPayloads.id, receipt.rawPayloadRef));
    }
    const bindings = await tx.select().from(adapterBindings).where(and(eq(adapterBindings.driver, driver), eq(adapterBindings.providerScope, f.scope), eq(adapterBindings.providerId, f.session)));
    let sequenceScopeId = bindings.find(b => b.ourKind === "sequence_scope")?.ourId;
    if (!sequenceScopeId) {
      sequenceScopeId = newId("sqs");
      await tx.insert(adapterBindings).values({ id: newId("bnd"), driver, providerScope: f.scope, providerId: f.session, ourKind: "sequence_scope", ourId: sequenceScopeId });
    }
    // FriendlyName is the med_ emitted by our committed document. It is not
    // enough alone: the intent's leg must have a matching scope/call binding.
    if (friendly && hasPrefix(friendly, "med")) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${driver}/media/${f.scope}/${friendly}`}, 0))`);
    const candidates = ours && friendly && hasPrefix(friendly, "med")
      ? await tx.select({ command: commands, binding: adapterBindings }).from(commands)
        .innerJoin(adapterBindings, and(eq(adapterBindings.ourKind, "leg"), eq(adapterBindings.driver, driver),
          eq(adapterBindings.providerScope, f.scope), sql`${adapterBindings.ourId} = ${commands.desiredEffect}->>'legId'`))
        // 0018: an external participant we originated into this room is correlated the same way.
        .where(and(sql`${commands.desiredEffect}->>'kind' IN ('member.join', 'participant.originate')`, sql`${commands.desiredEffect}->>'mediaSessionId' = ${friendly}`,
          ...(f.call ? [eq(adapterBindings.providerId, f.call)] : []))).limit(2) : [];
    const sessionBinding = bindings.find(b => b.ourKind === "media_session");
    // A conference-level event (start, end) names no call, so with an agent in
    // the room there are two join commands and neither is "the" match. The room
    // belongs to the command whose join first bound it — the anchor, normally
    // the customer's — so such events are scoped by that binding, never by
    // guessing between members.
    const anchored = !f.call && sessionBinding?.createdByCommandId && friendly === sessionBinding.ourId
      ? candidates.find(c => c.command.id === sessionBinding.createdByCommandId) ?? (await tx.select().from(commands)
        .where(and(eq(commands.id, sessionBinding.createdByCommandId), sql`${commands.desiredEffect}->>'mediaSessionId' = ${friendly}`)))
        .map(command => ({ command }))[0]
      : undefined;
    let command = anchored ? anchored.command : candidates.length === 1 ? candidates[0].command : undefined;
    if (command && f.label && (!hasPrefix(f.label, "leg") || f.label !== command.desiredEffect.legId)) command = undefined;
    if (command && sessionBinding && sessionBinding.ourId !== friendly) command = undefined;
    if (command && !sessionBinding) {
      const previous = await tx.select().from(adapterBindings).where(and(eq(adapterBindings.driver, driver),
        eq(adapterBindings.providerScope, f.scope), eq(adapterBindings.ourKind, "media_session"), eq(adapterBindings.ourId, friendly!))).limit(1);
      if (previous.length) command = undefined; // Never rebind a room to another incarnation by guessing.
      else await tx.insert(adapterBindings).values({ id: newId("bnd"), driver, providerScope: f.scope,
        providerId: f.session, ourKind: "media_session", ourId: friendly!, createdByCommandId: command.id });
    }
    if (!command && f.call && candidates.length === 0 && ours && friendly && hasPrefix(friendly, "med") && originatesUnder(driver)) {
      // 0018: a participant of this room whose call id is not bound yet, while
      // one of our originations into it is: its response (or the reconciler)
      // binds it in a moment. Leave the receipt pending; the worker retries.
      const [wait] = await tx.execute<{ wait: boolean }>(sql`SELECT (EXISTS (SELECT 1 FROM commands c JOIN command_submissions s ON s.command_id = c.id
          WHERE c.desired_effect->>'kind' = 'participant.originate' AND c.desired_effect->>'mediaSessionId' = ${friendly}
            AND c.state IN ('submitted', 'uncertain', 'accepted')
            AND NOT EXISTS (SELECT 1 FROM adapter_bindings b WHERE b.our_kind = 'leg' AND b.our_id = c.desired_effect->>'legId'))
        AND ${receipt.receivedAt.toISOString()}::timestamptz > clock_timestamp() - ${UNBOUND_ORIGINATION_GRACE_SECONDS} * interval '1 second') AS wait`);
      if (wait?.wait) return;
    }
    const [admission] = command ? await tx.select().from(admissions).where(eq(admissions.id, String(command.desiredEffect.admissionId))) : [];
    if (!admission || admission.operationId !== command?.operationId || admission.routingGeneration !== command?.routingGeneration) command = undefined;
    const joined = f.type === "member.joined";
    await tx.insert(observations).values({ id: newId("obs"), inboxId, rawPayloadRef: receipt.rawPayloadRef,
      adapterConnectionId: receipt.adapterConnectionId, adapterConnectionGeneration: receipt.adapterConnectionGeneration, receiveOrdinal: receipt.receiveOrdinal,
      sequenceScopeId, sequenceInScope: f.sequence, type: f.type, receivedAt: receipt.receivedAt,
      providerTime: f.providerTime, timingQuality: f.providerTime ? "provider-asserted" : "unknown", clockQuality: "unknown", errorBoundMs: null, clockErrorBoundMs: null,
      completeness: "observed", source: "provider-event", ownershipState: command ? "attributed" : "unattributed",
      tenantId: command?.tenantId ?? null, clientId: command?.clientId ?? null, interactionId: command?.interactionId ?? null,
      mediaSessionId: command ? friendly : null, legId: command && f.call ? String(command.desiredEffect.legId) : null,
      admissionId: command && f.call ? admission.id : null, causingOperationId: command && joined ? command.operationId : null,
      causingCommandId: command && joined ? command.id : null,
      // The immutable admission/intent carries this correlation generation.
      // Never substitute the interaction's CURRENT generation for a late event.
      generationsEchoed: command ? { routingGeneration: command.routingGeneration! } : null,
      payload: command ? { planRevision: command.desiredEffect.planRevision, ...(f.type === "member.left" ? f.leftReason : {}) } : {} });
    if (!command) await quarantine(tx, inboxId, receipt.rawPayloadRef, "unattributed_conference_callback");
  });
}

/** Recover this driver's verified callbacks stranded between durable intake and normalization. */
export async function normalizePendingConference(reader: ConferenceReader, each?: EachItem): Promise<void> {
  const rows = await db.select({ id: observationInbox.id }).from(observationInbox)
    .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef)).where(and(eq(observationInbox.state, "pending"),
      eq(observationInbox.eventType, "conference-status"), eq(rawPayloads.driver, reader.driver),
      sql`NOT EXISTS (SELECT 1 FROM observations WHERE inbox_id = ${observationInbox.id})`)).orderBy(observationInbox.id).limit(25);
  for (const row of rows) {
    if (each) await each("normalize:conference", String(row.id), () => normalizeConference(reader, row.id));
    else await normalizeConference(reader, row.id);
  }
}
