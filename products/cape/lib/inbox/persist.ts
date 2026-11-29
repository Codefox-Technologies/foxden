import { createHash } from "node:crypto";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { eq, sql } from "drizzle-orm";
import { isUniqueViolation, violatedConstraint } from "@codefox/shared/http/action.ts";

import { db, type Tx } from "@/lib/db/client";
import { adapterConnections, observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { newId } from "@/lib/ids";
import type { DriverId, ReceiptRedaction, VerificationEvidence } from "@/lib/driver/types";

/**
 * The inbox: **persist before you interpret** (`05` v3 OB-1).
 *
 * Every provider delivery lands here — the body as bytes, the headers, the URL
 * we verified against, the verification result, the receive ordinal and the
 * stable key — before anything reads its meaning. That ordering is the whole
 * recovery story: an engine that dies between receiving and applying has lost
 * nothing. Twilio's own retry is one attempt, on connection-establishment
 * failure only [T14], so a delivery we drop is usually a delivery gone for
 * good; OB-13's expected-observation fetch is the only recovery and it costs a
 * round trip.
 */

export type PersistOutcome =
  /** First time we have seen this occurrence; the caller should go on to interpret it. */
  | { status: "stored"; inboxId: bigint; receiveOrdinal: number }
  /** A redelivery of an occurrence already stored; acknowledge 2xx and do nothing else. */
  | { status: "duplicate"; inboxId: bigint }
  /** Stored, but unverified: kept for forensics and never applied to any tenant's state. */
  | { status: "refused"; inboxId: bigint };

export interface Delivery {
  /** From the route the delivery arrived on, never from its body (DR §4.5). */
  driver: DriverId;
  eventType: string;
  /** `null` = no occurrence term in this delivery; never collapse it onto an earlier one. */
  stableKey: string | null;
  signatureVerified: boolean;
  verification: VerificationEvidence;
  receivedAt: Date;
  idempotencyToken: string | null;
  /**
   * Ordinary receipts keep the body **exactly as received**. Bearer-carrying
   * instructions instead supply the labelled allowlist derivative after original
   * verification (OB-9 / rulings 27–28), with only count/size for omitted fields.
   *
   * For ordinary receipts this is not the parsed object. A parsed body round-tripped through JSONB loses
   * whitespace, object-key order and duplicate keys, and a form body loses
   * field multiplicity — so the stored copy could not reproduce the
   * `bodySHA256` or the signed string, and the delivery would be unverifiable
   * after the fact. Keeping the bytes is the difference between a record and a
   * summary.
   */
  rawBody: Uint8Array;
  contentType: string | null;
  /** Signed URL, or its labelled credential-redacted form for instructions. */
  url: string;
  headers: Record<string, string>;
  /** OB-9: instruction receipts redact bearer URLs AFTER in-memory verification. */
  redaction?: ReceiptRedaction;
}

/** What goes in `raw_payloads.body`: a versioned envelope, bytes included. */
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
  /** Set when this receipt is a redelivery of an occurrence already stored. */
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
 * The dedupe slot for a delivery that carries no occurrence term.
 *
 * `observation_inbox.stable_key` is NOT NULL with a unique index, so a
 * no-occurrence delivery still needs a value — and it must be one that can
 * never equal another delivery's, or the no-collapse rule (OB-12) would be
 * undone by the schema.
 */
function slotFor(stableKey: string | null): string {
  return stableKey ?? `no-occurrence|${newId("obs")}`;
}

/**
 * A duplicate is specifically a collision on the **stable-key** index.
 *
 * Two traps here, both found in review. Drizzle wraps driver errors and the
 * SQLSTATE lives on `cause`, so reading `e.code` directly is always false and
 * the duplicate path never runs. And any *other* unique violation — the
 * receive-ordinal index, or a constraint added later — is a different fault:
 * reporting it as `duplicate` would drop a delivery while claiming it was
 * already stored.
 */
const STABLE_KEY_INDEX = "observation_inbox_stable_key_idx";

function isStableKeyCollision(e: unknown): boolean {
  return isUniqueViolation(e) && violatedConstraint(e) === STABLE_KEY_INDEX;
}

/**
 * The webhook "connection".
 *
 * Webhooks have no long-lived link, but `receiveOrdinal` is only meaningful
 * inside one `(connection, generation)` scope (OBS-6/OBS-7), so the process
 * opens one row and orders its deliveries within it. GEN-2 is why keeping this
 * simple is safe: the generation orders and dedupes input and is explicitly
 * **not** a routing fence — it may never gate a join, a connect or an agent
 * state change.
 */
// A connection belongs to this process instance only: restarts mint a new acn_.
// 9L A7: allocate every receipt (including retries) from a scope-local counter,
// never from erasable inbox history. Gaps on rollback are intentional.
// DT C4: one per driver. A single process-wide connection took the driver of
// whichever delivery came first, so a Telnyx receipt could be ordered in a
// `twilio` connection — its driver silently decided by arrival order.
const connections = new Map<DriverId, Promise<{ id: string; ordinal: number }>>();

export function webhookConnection(driver: DriverId): Promise<{ id: string; ordinal: number }> {
  const open = connections.get(driver);
  if (open) return open;

  const mine = (async () => {
    const id = newId("acn");
    await db.insert(adapterConnections).values({ id, driver, generation: 1, state: "connected" });
    return { id, ordinal: 0 };
  })();
  connections.set(driver, mine);

  // Memoising the promise is what makes this single-flight — caching the id
  // instead leaves a window in which every concurrent caller opens a
  // connection of its own, and a burst of webhooks is then all ordinal 1 in a
  // scope of one. But a memoised REJECTED promise is worse than either: one
  // failed insert during a brief database outage would be handed to every
  // later delivery for the life of the process, turning a transient fault into
  // permanent callback loss. So a failure clears the cache — and only if it is
  // still its own, so a stale failure cannot evict a newer live attempt.
  mine.catch(() => {
    if (connections.get(driver) === mine) connections.delete(driver);
  });

  return mine;
}

/** Test seam: forget the cached connections so each case gets its own ordinal scope. */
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
 * Review M6 (security): Twilio's signature header is never kept. It carries no timestamp, so a stored one stays
 * replayable against the same URL; the verification result is kept (`verification`). Telnyx's stays: it signs
 * `timestamp|body`, is refused 300 s after its timestamp, and is what lets the stored bytes be re-verified.
 */
const UNKEPT_HEADERS = new Set(["x-twilio-signature"]);
function keptHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !UNKEPT_HEADERS.has(name.toLowerCase())));
}

/**
 * Review I2 (security): an unverified delivery is evidence that someone posted, not of anything a provider said, so
 * what is kept of it is that: why it was refused, how big it was, its hash, and the address it came from — never its
 * bytes or its headers (anyone can choose both, and they were 85 KB a post). It takes no adapter-connection lock: its
 * row needs none, and a flood must not queue the real deliveries behind it. Routes rate-limit before this is reached
 * (`refuseBeforePersist`), and `sweepInboxRetention` deletes these rows after 30 days.
 */
async function persistRefused(d: Delivery, slot: string, scope: ReceiveScope): Promise<PersistOutcome> {
  const rawId = newId("raw");
  // The first hop, as the request guard reads it (`@codefox/shared/http/client-ip`), from the stored header map.
  const header = (name: string) => Object.entries(d.headers).find(([n]) => n.toLowerCase() === name)?.[1] ?? null;
  const ip = firstHopClientIp({ get: header }) ?? null;
  return db.transaction(async (tx) => {
    // The receipt's envelope (with an instruction's redaction record, when it has one), less the bytes.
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
      // If the row is gone the lock protects nothing and the ordinals that
      // follow would be unserialised — fail loudly rather than allocate anyway.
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

/** UTF-8 verification view; the envelope bytes remain authoritative for forensics. */
export function decodeEnvelope(body: Record<string, unknown>): { rawBody: string; url: string } | null {
  if ((body?.v !== 1 && body?.v !== 2) || body.encoding !== "base64" || typeof body.bytes !== "string") return null;
  return { rawBody: Buffer.from(body.bytes, "base64").toString("utf8"), url: String(body.url ?? "") };
}

/** OBS-2/OBS-3: interpretation always leaves a disposition and a named reason. */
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

/** Link initialization and its receipt in the same transaction (OB-8 / 9L A1). */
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
