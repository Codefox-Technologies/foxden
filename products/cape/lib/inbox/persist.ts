import { createHash } from "node:crypto";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { eq, sql } from "drizzle-orm";
import { isUniqueViolation, violatedConstraint } from "@codefox/shared/http/action.ts";

import { db, type Tx } from "@/lib/db/client";
import { adapterConnections, observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { newId } from "@/lib/ids";
import type { DriverId, ReceiptRedaction, VerificationEvidence } from "@/lib/driver/types";

/**
 * Persist before you interpret: an engine that dies between receiving and applying has then lost nothing. Twilio
 * retries once, on a connection failure only, so a delivery we drop is usually gone for good.
 */

export type PersistOutcome =
  | { status: "stored"; inboxId: bigint; receiveOrdinal: number }
  | { status: "duplicate"; inboxId: bigint }
  /** Stored, but unverified: kept for forensics and never applied to any tenant's state. */
  | { status: "refused"; inboxId: bigint };

export interface Delivery {
  /** From the route the delivery arrived on, never from its body. */
  driver: DriverId;
  eventType: string;
  /** `null`: no occurrence term. Never collapse it onto an earlier one. */
  stableKey: string | null;
  signatureVerified: boolean;
  verification: VerificationEvidence;
  receivedAt: Date;
  idempotencyToken: string | null;
  /**
   * Ordinary receipts keep the body exactly as received: a parsed one could not reproduce the hash or the signed
   * string. Bearer-carrying instructions keep only the allowlisted derivative, made after the original was verified.
   */
  rawBody: Uint8Array;
  contentType: string | null;
  /** Signed URL, or its labelled credential-redacted form for instructions. */
  url: string;
  headers: Record<string, string>;
  /** Instruction receipts redact bearer URLs AFTER in-memory verification. */
  redaction?: ReceiptRedaction;
}

interface RawEnvelope extends Record<string, unknown> {
  v: 2;
  encoding: "base64";
  bytes: string;
  contentType: string | null;
  url: string;
  eventType: string;
  stableKey: string;
  signatureVerified: "yes" | "no";
  idempotencyToken: string | null;
  duplicateOf?: string;
}

interface ReceiveScope { adapterConnectionId: string; adapterConnectionGeneration: number; receiveOrdinal: number }

function envelope(d: Delivery, slot: string, scope: ReceiveScope, duplicateOf?: bigint): RawEnvelope {
  const env: RawEnvelope = {
    v: 2,
    ...scope,
    receivedAt: d.receivedAt.toISOString(),
    verification: d.verification,
    encoding: "base64",
    bytes: Buffer.from(d.rawBody).toString("base64"),
    contentType: d.contentType,
    url: d.url,
    eventType: d.eventType,
    stableKey: slot,
    signatureVerified: d.signatureVerified ? "yes" : "no",
    idempotencyToken: d.idempotencyToken,
  };
  if (duplicateOf !== undefined) env.duplicateOf = String(duplicateOf);
  if (d.redaction) {
    env.tokenHash = d.redaction.tokenHashes.length === 1 ? d.redaction.tokenHashes[0] : null;
    env.tokenHashes = d.redaction.tokenHashes;
    env.bodyRedacted = d.redaction.bodyRedacted;
    // An explicit exception to original-byte retention: the credential-bearing
    // original is gone, so this derivative cannot independently reverify it.
    env.evidenceForm = "redacted-derivative";
    env.originalSignatureReproducible = false;
    env.fieldPolicy = d.redaction.fieldPolicy;
    env.verification = { ...d.verification, urlRedacted: true, url: d.url, configIdBasis: "original-verification-url" };
  }
  return env;
}

/**
 * `stable_key` is NOT NULL and unique, so a delivery with no occurrence term needs a value that can never equal
 * another's.
 */
function slotFor(stableKey: string | null): string {
  return stableKey ?? `no-occurrence|${newId("obs")}`;
}

/**
 * Drizzle wraps driver errors and the SQLSTATE lives on `cause`, so `e.code` is always empty. Only a collision on the
 * stable-key index is a duplicate: reporting any other unique violation as one would drop a delivery while claiming
 * it was stored.
 */
const STABLE_KEY_INDEX = "observation_inbox_stable_key_idx";

function isStableKeyCollision(e: unknown): boolean {
  return isUniqueViolation(e) && violatedConstraint(e) === STABLE_KEY_INDEX;
}

/**
 * `receiveOrdinal` is only meaningful inside one `(connection, generation)`. The generation orders and dedupes input;
 * it must never gate a join, a connect or an agent state change.
 */
// Restarts mint a new connection. Ordinals come from this counter, never from erasable inbox history; gaps on
// rollback are intentional. One per driver, or a receipt could be ordered in another driver's connection.
const connections = new Map<DriverId, Promise<{ id: string; ordinal: number }>>();

function webhookConnection(driver: DriverId): Promise<{ id: string; ordinal: number }> {
  const open = connections.get(driver);
  if (open) return open;

  const mine = (async () => {
    const id = newId("acn");
    await db.insert(adapterConnections).values({ id, driver, generation: 1, state: "connected" });
    return { id, ordinal: 0 };
  })();
  connections.set(driver, mine);

  // Memoising the promise keeps concurrent callers on one connection. A memoised rejection would lose every later
  // delivery, so a failure clears the cache, but only if it is still its own.
  mine.catch(() => {
    if (connections.get(driver) === mine) connections.delete(driver);
  });

  return mine;
}

export function resetWebhookConnection(): void {
  connections.clear();
}

async function findVerified(slot: string): Promise<bigint | null> {
  const rows = await db
    .select({ id: observationInbox.id })
    .from(observationInbox)
    .where(sql`stable_key = ${slot} AND signature_verified = 'yes'`)
    .limit(1);
  return rows.length > 0 ? rows[0].id : null;
}

/** A retry still leaves a receipt, linked to the occurrence it repeats. */
async function recordDuplicateReceipt(d: Delivery, slot: string, inboxId: bigint, scope: ReceiveScope): Promise<void> {
  await db.insert(rawPayloads).values({
    id: newId("raw"),
    driver: d.driver,
    kind: "webhook",
    body: envelope(d, slot, scope, inboxId),
    headers: keptHeaders(d.headers),
  });
}

/**
 * Twilio's signature header is never kept: it carries no timestamp, so a stored one stays replayable. Telnyx's is: it
 * expires 300 s after its timestamp, and lets the stored bytes be re-verified.
 */
const UNKEPT_HEADERS = new Set(["x-twilio-signature"]);
function keptHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !UNKEPT_HEADERS.has(name.toLowerCase())));
}

/**
 * An unverified delivery keeps only why it was refused, its size and hash, and its address, never its bytes or
 * headers: anyone can choose both. It takes no adapter-connection lock, so a flood cannot queue the real deliveries
 * behind it.
 */
async function persistRefused(d: Delivery, slot: string, scope: ReceiveScope): Promise<PersistOutcome> {
  const rawId = newId("raw");
  // The first hop, as the request guard reads it (`@codefox/shared/http/client-ip`), from the stored header map.
  const header = (name: string) => Object.entries(d.headers).find(([n]) => n.toLowerCase() === name)?.[1] ?? null;
  const ip = firstHopClientIp({ get: header }) ?? null;
  return db.transaction(async (tx) => {
    const { bytes: _bytes, encoding: _encoding, ...kept } = envelope({ ...d, idempotencyToken: null }, slot, scope);
    await tx.insert(rawPayloads).values({ id: rawId, driver: d.driver, kind: "webhook", headers: null, body: {
      ...kept, v: 3, refusedForm: "unverified-evidence-only", size: d.rawBody.byteLength,
      sha256: createHash("sha256").update(d.rawBody).digest("hex"), ip,
    } });
    const [row] = await tx.insert(observationInbox).values({ ...scope, receivedAt: d.receivedAt, eventType: d.eventType, stableKey: slot,
      idempotencyToken: null, signatureVerified: "no", rawPayloadRef: rawId, state: "refused" }).returning({ id: observationInbox.id });
    return { status: "refused", inboxId: row.id } as const;
  });
}

export async function persistDelivery(delivery: Delivery): Promise<PersistOutcome> {
  if (delivery.signatureVerified !== delivery.verification.result.valid) throw new Error("inconsistent verification evidence");
  const connection = await webhookConnection(delivery.driver);
  const acn = connection.id;
  const scope = { adapterConnectionId: acn, adapterConnectionGeneration: 1, receiveOrdinal: ++connection.ordinal };
  const slot = slotFor(delivery.stableKey);
  if (!delivery.signatureVerified) return persistRefused(delivery, slot, scope);

  // Redelivery is the common case and does not need to queue behind live
  // traffic. The unique index below is what makes the decision authoritative.
  const seen = await findVerified(slot);
  if (seen) {
    await recordDuplicateReceipt(delivery, slot, seen, scope);
    return { status: "duplicate", inboxId: seen };
  }

  try {
    return await db.transaction(async (tx) => {
      // Keep the scope row present throughout receipt persistence. The counter
      // is process-local, but every successful receipt durably records its value.
      const locked = await tx.execute(sql`SELECT id FROM adapter_connections WHERE id = ${acn} FOR UPDATE`);
      // If the row is gone the lock protects nothing and the ordinals that follow would be unserialised: fail loudly rather
      // than allocate anyway.
      if (locked.length !== 1) {
        throw new Error(`inbox: adapter connection ${acn} is missing; ordinal allocation is unserialised`);
      }

      // The receipt and the inbox row commit together. Written separately, a
      // crash between them leaves bytes nothing points at and an inbox row
      // pointing at nothing.
      const rawId = newId("raw");
      await tx.insert(rawPayloads).values({
        id: rawId,
        driver: delivery.driver,
        kind: "webhook",
        body: envelope(delivery, slot, scope),
        headers: keptHeaders(delivery.headers),
      });

      const [row] = await tx
        .insert(observationInbox)
        .values({
          ...scope,
          receivedAt: delivery.receivedAt,
          eventType: delivery.eventType,
          stableKey: slot,
          idempotencyToken: delivery.idempotencyToken,
          signatureVerified: "yes",
          rawPayloadRef: rawId,
          state: "pending",
        })
        .returning({ id: observationInbox.id, receiveOrdinal: observationInbox.receiveOrdinal });

      return { status: "stored", inboxId: row.id, receiveOrdinal: row.receiveOrdinal } as const;
    });
  } catch (e) {
    // Two verified deliveries of one occurrence arriving together, where both
    // passed the preflight read. Anything else is a real fault and is rethrown.
    if (!isStableKeyCollision(e)) throw e;
    const existing = await findVerified(slot);
    if (existing === null) throw e;
    await recordDuplicateReceipt(delivery, slot, existing, scope);
    return { status: "duplicate", inboxId: existing };
  }
}

/** Interpretation always leaves a disposition and a named reason. */
export async function quarantineDelivery(inboxId: bigint, reason: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.update(observationInbox).set({ state: "quarantined" })
      .where(eq(observationInbox.id, inboxId)).returning();
    if (!row) throw new Error("inbox receipt missing");
    await tx.update(rawPayloads).set({
      body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition: { state: "quarantined", reason } })}::jsonb`,
    }).where(eq(rawPayloads.id, row.rawPayloadRef));
  });
}

/** A verified delivery this instance declines to act on, with the reason recorded (never left pending for a sweep to guess about). */
export async function refuseDelivery(inboxId: bigint, reason: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.update(observationInbox).set({ state: "refused" })
      .where(eq(observationInbox.id, inboxId)).returning();
    if (!row) throw new Error("inbox receipt missing");
    await tx.update(rawPayloads).set({
      body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition: { state: "refused", reason } })}::jsonb`,
    }).where(eq(rawPayloads.id, row.rawPayloadRef));
  });
}

export async function disposeInstructionReceipt(tx: Tx, inboxId: bigint, disposition: {
  state: "applied" | "refused";
  reason: string;
  legId: string;
  interactionId: string;
  operationId?: string;
}): Promise<void> {
  const [row] = await tx.update(observationInbox).set({ state: disposition.state, appliedAt: disposition.state === "applied" ? new Date() : null })
    .where(eq(observationInbox.id, inboxId)).returning();
  if (!row || row.signatureVerified !== "yes") throw new Error("verified instruction receipt required");
  await tx.update(rawPayloads).set({
    body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition })}::jsonb`,
  }).where(eq(rawPayloads.id, row.rawPayloadRef));
}
