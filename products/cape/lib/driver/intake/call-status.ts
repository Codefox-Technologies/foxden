import { and, desc, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { interactions, legs } from "@/lib/db/schema/engine";
import { commands } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox, observations, rawPayloads } from "@/lib/db/schema/observations";
import { newId } from "@/lib/ids";
import { driverConfig } from "@/lib/driver/config";
import type { DriverId, EachItem } from "@/lib/driver/types";

/**
 * Call-status intake, provider-neutral (driver slice 1; moved out of
 * `lib/driver/twilio/call-observation.ts`, which is now its Twilio reader).
 * A driver supplies how its form is read; what becomes an observation — and
 * how it is attributed — is the same for every driver.
 */
export interface CallStatusFields {
  /** The provider scope the call id lives in (Twilio: the account; Telnyx: the account's user id). */
  scope: string;
  call: string;
  status: string;
  sequence: number | null;
  providerTime: Date | null;
  /** Which party's hang-up ended the call, where the provider says (Telnyx's
   * `HangupSource`); absent where it does not (Twilio's call-status). */
  endedBy?: "caller" | "callee" | null;
  /** Plan 03 P1: the final status's SIP cause and answer time, where the provider says (Telnyx's `SipHangupCause`,
   * `AnsweredTime`) — kept only on an outbound customer leg's observation, whose system outcome they decide. */
  sipCause?: string | null;
  answeredTime?: string | null;
}
export interface CallStatusReader {
  driver: DriverId;
  /** Throws on a malformed callback (quarantined); never guesses a missing identity. */
  read(p: URLSearchParams): CallStatusFields;
  /** The occurrence key (OBS-24), or null when the delivery carries none. */
  stableKey(p: URLSearchParams): string | null;
  terminal: readonly string[];
  /** Whether this delivery belongs to this instance's provider configuration (Twilio: its account). */
  ours(fields: CallStatusFields, p: URLSearchParams): boolean;
}

/**
 * 0018: how long a callback for a call id we hold no binding for is kept
 * pending while one of our external originations is in flight. The
 * origination's REST response is what binds its id; a `ringing` (or a
 * fast `busy`) can overtake it, and a lost response is bound later by the
 * reconciler (RN-8's first step is at 10 s). Past this it is quarantined as
 * before — unattributed, never guessed.
 */
export const UNBOUND_ORIGINATION_GRACE_SECONDS = 30;
/**
 * DV B1: only the instance driver's callbacks wait. The engine originates under
 * the instance driver alone, so an origination in flight says nothing about
 * another driver's call ids — and that driver's receipts have no sweep to
 * retry them, so a wait would strand them pending for good. (Scoping the SQL
 * instead would need a driver on `commands`, which has none: its driver IS
 * the instance's.)
 */
export const originatesUnder = (driver: DriverId): boolean => driver === driverConfig().id;
/** An origination of ours whose call id may not be bound yet. */
export const originationInFlightSql = sql`EXISTS (SELECT 1 FROM commands c JOIN command_submissions s ON s.command_id = c.id
  WHERE c.desired_effect->>'kind' = 'participant.originate' AND c.state IN ('submitted', 'uncertain', 'accepted')
    AND s.pre_send_at > clock_timestamp() - interval '5 minutes'
    AND NOT EXISTS (SELECT 1 FROM adapter_bindings b WHERE b.our_kind = 'leg' AND b.our_id = c.desired_effect->>'legId'))`;

async function dispose(tx: Tx, inboxId: bigint, rawId: string, state: "quarantined" | "refused", reason: string) {
  await tx.update(observationInbox).set({ state, appliedAt: null }).where(eq(observationInbox.id, inboxId));
  await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition: { state, reason } })}::jsonb` }).where(eq(rawPayloads.id, rawId));
}

/** OB-1/OBS-25 for call status callbacks: the receipt has already committed.
 * Only a terminal status becomes an observation (`leg.ended`) — plus 0018's
 * `ringing` of an external leg (`leg.ringing`) — and only a leg bound to that
 * exact scope/call id under this driver is attributed — never a guess. */
export async function normalizeCallStatus(reader: CallStatusReader, inboxId: bigint): Promise<void> {
  const [input] = await db.select({ inbox: observationInbox, raw: rawPayloads }).from(observationInbox)
    .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef)).where(eq(observationInbox.id, inboxId));
  if (!input || input.inbox.state !== "pending" || input.inbox.signatureVerified !== "yes" || input.raw.driver !== reader.driver) return;
  const body = input.raw.body;
  const p = new URLSearchParams(typeof body?.bytes === "string" ? Buffer.from(body.bytes, "base64").toString("utf8") : "");
  let f: CallStatusFields;
  try {
    if (input.raw.erasedAt || !String(body?.contentType).startsWith("application/x-www-form-urlencoded")) throw new Error("missing_form_evidence");
    f = reader.read(p);
  } catch {
    await db.transaction(async tx => {
      const [row] = await tx.select().from(observationInbox).where(eq(observationInbox.id, inboxId)).for("update");
      if (row?.state === "pending") await dispose(tx, row.id, row.rawPayloadRef, "quarantined", "malformed_call_status_callback");
    });
    return;
  }
  const { scope: account, call, status, sequence: seq, providerTime } = f;
  const ours = reader.ours(f, p), driver = reader.driver;
  const stableKey = reader.stableKey(p);
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${driver}/call/${account}/${call}`}, 0))`);
    const [receipt] = await tx.select().from(observationInbox).where(eq(observationInbox.id, inboxId)).for("update");
    if (receipt?.state !== "pending") return;
    if ((await tx.select({ id: observations.id }).from(observations).where(eq(observations.inboxId, inboxId)).limit(1)).length) return;
    // A progress status is retained evidence, not a leg fact — except 0018's
    // `ringing` for an external leg we originated: TX-4's alerting point; and
    // plan 03 P1's `ringing` and answer (`in-progress`) of an outbound customer:
    // the console's "Ringing", and the answer a conference join cannot prove.
    const ringing = status === "ringing", answered = status === "in-progress" || status === "answered";
    if (!reader.terminal.includes(status) && !ringing && !answered) return dispose(tx, inboxId, receipt.rawPayloadRef, "refused", "non_terminal_call_status");
    if (stableKey) {
      const [canonical] = await tx.select().from(observationInbox).where(and(eq(observationInbox.stableKey, stableKey), eq(observationInbox.signatureVerified, "yes"))).limit(1);
      if (canonical && canonical.id !== inboxId) {
        await tx.update(observationInbox).set({ state: "refused" }).where(eq(observationInbox.id, inboxId));
        await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ stableKey, duplicateOf: String(canonical.id), disposition: { state: "refused", reason: "duplicate_occurrence" } })}::jsonb` }).where(eq(rawPayloads.id, receipt.rawPayloadRef));
        return;
      }
      await tx.update(observationInbox).set({ stableKey }).where(eq(observationInbox.id, inboxId));
      await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ stableKey })}::jsonb` }).where(eq(rawPayloads.id, receipt.rawPayloadRef));
    }
    const bindings = await tx.select().from(adapterBindings).where(and(eq(adapterBindings.driver, driver), eq(adapterBindings.providerScope, account), eq(adapterBindings.providerId, call)));
    let sequenceScopeId = bindings.find(b => b.ourKind === "sequence_scope")?.ourId;
    if (!sequenceScopeId) {
      sequenceScopeId = newId("sqs");
      await tx.insert(adapterBindings).values({ id: newId("bnd"), driver, providerScope: account, providerId: call, ourKind: "sequence_scope", ourId: sequenceScopeId });
    }
    const legBinding = ours ? bindings.find(b => b.ourKind === "leg") : undefined;
    const [owner] = legBinding ? await tx.select({ leg: legs, interaction: interactions }).from(legs)
      .innerJoin(interactions, eq(interactions.id, legs.interactionId)).where(eq(legs.id, legBinding.ourId)) : [];
    if (!legBinding && ours && originatesUnder(driver)) {
      // 0018: possibly our origination's, bound a moment from now. Leave it pending (the worker retries).
      const [wait] = await tx.execute<{ wait: boolean }>(sql`SELECT (${originationInFlightSql}
        AND ${receipt.receivedAt.toISOString()}::timestamptz > clock_timestamp() - ${UNBOUND_ORIGINATION_GRACE_SECONDS} * interval '1 second') AS wait`);
      if (wait?.wait) return;
    }
    const outbound = owner?.leg.role === "customer" && !!owner.leg.attemptId;
    if ((ringing && owner?.leg.role !== "external" && !outbound) || (answered && !outbound))
      return dispose(tx, inboxId, receipt.rawPayloadRef, "refused", "non_terminal_call_status");
    const progress = ringing || answered;
    // Our termination of this exact leg, whatever its state: the engine decides
    // whether the fact is timely enough to effect it (OP-2/OP-4).
    const [termination] = owner ? await tx.select().from(commands).where(and(eq(commands.interactionId, owner.interaction.id),
      sql`${commands.desiredEffect}->>'kind' = 'leg.terminate-obsolete'`, sql`${commands.desiredEffect}->>'legId' = ${owner.leg.id}`))
      .orderBy(desc(commands.decisionSeq)).limit(1) : [];
    await tx.insert(observations).values({ id: newId("obs"), inboxId, rawPayloadRef: receipt.rawPayloadRef,
      adapterConnectionId: receipt.adapterConnectionId, adapterConnectionGeneration: receipt.adapterConnectionGeneration, receiveOrdinal: receipt.receiveOrdinal,
      sequenceScopeId, sequenceInScope: seq, type: ringing ? "leg.ringing" : answered ? "leg.answered" : "leg.ended", receivedAt: receipt.receivedAt,
      providerTime, timingQuality: providerTime ? "provider-asserted" : "unknown", clockQuality: "unknown", errorBoundMs: null, clockErrorBoundMs: null,
      completeness: "observed", source: "provider-event", ownershipState: owner ? "attributed" : "unattributed",
      tenantId: owner?.interaction.tenantId ?? null, clientId: owner?.interaction.clientId ?? null, interactionId: owner?.interaction.id ?? null,
      legId: owner?.leg.id ?? null, causingOperationId: progress ? null : termination?.operationId ?? null, causingCommandId: progress ? null : termination?.id ?? null,
      payload: owner ? { callStatus: status, ...(f.endedBy ? { endedBy: f.endedBy } : {}),
        ...(outbound && f.sipCause ? { sipHangupCause: f.sipCause } : {}), ...(outbound && f.answeredTime ? { answeredTime: f.answeredTime } : {}) } : {} });
    if (!owner) await dispose(tx, inboxId, receipt.rawPayloadRef, "quarantined", "unattributed_call_status_callback");
  });
}

/** Recover this driver's verified callbacks stranded between durable intake and normalization. */
export async function normalizePendingCallStatus(reader: CallStatusReader, each?: EachItem): Promise<void> {
  const rows = await db.select({ id: observationInbox.id }).from(observationInbox)
    .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef)).where(and(eq(observationInbox.state, "pending"),
      eq(observationInbox.eventType, "call-status"), eq(rawPayloads.driver, reader.driver),
      sql`NOT EXISTS (SELECT 1 FROM observations WHERE inbox_id = ${observationInbox.id})`)).orderBy(observationInbox.id).limit(25);
  for (const row of rows) {
    if (each) await each("normalize:call-status", String(row.id), () => normalizeCallStatus(reader, row.id));
    else await normalizeCallStatus(reader, row.id);
  }
}
