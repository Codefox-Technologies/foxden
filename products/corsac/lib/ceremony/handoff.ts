import { createHash } from "node:crypto";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";
import { randomId } from "@codefox/shared/ids/index.ts";
import { and, eq, lt } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { signatureHandoffs } from "@/lib/db/schema";
import { alphabet, newId } from "@/lib/ids";
import { getObject, putObject } from "@/lib/storage";
import { appendEvent } from "@/lib/audit/log";
import { NotFoundError, ValidationError } from "./errors";
import {
  actorOf,
  type ActionMeta,
  assertSignaturePng,
  ownEditableField,
  requireConsent,
  requireOtpSatisfied,
} from "./guards";
import { insertField } from "./actions";
import { type FieldRow, requireActiveCeremony } from "./state";

/**
 * A handoff is a weak capability on purpose: anyone who can see the screen can photograph the QR, so the pair
 * code counts as public once drawn.
 * 1. A resolved handoff can upload one PNG for one field of one document. It cannot read the document, sign,
 * enumerate or be replayed.
 * 2. What the phone delivers is a proposal, and becomes a signature only when the person in the verified
 * desktop session accepts it.
 * 3. The phone never writes to the hash chain. Every event is appended with the desktop's actor. The phone's
 * own IP and user agent ride the payload as claims: in the actor they would let a photographer choose the IP
 * in legally binding evidence.
 */

/** ~71 bits: a per-IP limiter is no defence, because an attacker rotates the header. */
const PAIR_CODE_LENGTH = 12;
const pairCode = () => randomId(PAIR_CODE_LENGTH, alphabet);

/** Short enough that a stale code on a screen is useless, long enough to walk to your phone. */
const TTL_MS = 10 * 60 * 1000;

/** Durable, per handoff. At the cap the row dies; the request is not merely throttled. */
const MAX_FAILED_RESOLVES = 5;

interface MintedHandoff {
  id: string;
  url: string;
  expiresAt: Date;
}

/**
 * Without TLS the link and the PNG on it can be read and rewritten by anything on the path, so the feature
 * does not exist over plain http.
 */
export function handoffAvailable(): boolean {
  return env().BASE_URL.startsWith("https://");
}

export async function mintHandoff(
  db: Db,
  token: string,
  fieldId: string,
  meta: ActionMeta,
): Promise<MintedHandoff> {
  if (!handoffAvailable()) {
    throw new ValidationError("Signing on a phone requires this instance to be served over HTTPS");
  }
  return db.transaction(async (tx) => {
    const ctx = await requireActiveCeremony(tx, token);
    await requireOtpSatisfied(tx, ctx, meta);
    await requireConsent(tx, ctx);
    const field = await ownEditableField(tx, ctx, fieldId);
    if (field.type !== "signature" && field.type !== "initials") {
      throw new ValidationError("Only a signature field can be handed to a phone");
    }

    // One live handoff per recipient.
    await tx
      .delete(signatureHandoffs)
      .where(
        and(
          eq(signatureHandoffs.recipientId, ctx.recipient.id),
          eq(signatureHandoffs.state, "pending"),
        ),
      );

    const id = newId("hof");
    const code = pairCode();
    const expiresAt = new Date(Date.now() + TTL_MS);
    await tx.insert(signatureHandoffs).values({
      id,
      documentId: ctx.doc.id,
      recipientId: ctx.recipient.id,
      fieldId: field.id,
      pairCode: code,
      state: "pending",
      expiresAt,
    });

    return { id, url: `${env().BASE_URL}/h/${code}`, expiresAt };
  });
}

/** Nothing about the document. */
interface ResolvedHandoff {
  id: string;
  kind: "signature" | "initials";
  expiresAt: Date;
}

/**
 * "No such code", "expired" and "already used" are the same answer: a guesser must not learn which guesses
 * were close.
 */
export async function resolveHandoff(db: Db, code: string): Promise<ResolvedHandoff> {
  const [row] = await db
    .select()
    .from(signatureHandoffs)
    .where(eq(signatureHandoffs.pairCode, code))
    .limit(1);

  if (!row || row.state !== "pending" || row.expiresAt.getTime() < Date.now()) {
    throw new NotFoundError("That code is not valid");
  }

  return { id: row.id, kind: "signature", expiresAt: row.expiresAt };
}

/** Durable, against the code the guesser aimed at. */
export async function noteFailedResolve(db: Db, code: string): Promise<void> {
  const [row] = await db
    .select({ id: signatureHandoffs.id, failedResolves: signatureHandoffs.failedResolves })
    .from(signatureHandoffs)
    .where(eq(signatureHandoffs.pairCode, code))
    .limit(1);
  if (!row) return;
  const next = row.failedResolves + 1;
  if (next >= MAX_FAILED_RESOLVES) {
    await db.delete(signatureHandoffs).where(eq(signatureHandoffs.id, row.id));
    return;
  }
  await db
    .update(signatureHandoffs)
    .set({ failedResolves: next })
    .where(eq(signatureHandoffs.id, row.id));
}

/**
 * The phone's metadata is stored as a claim on the row. Appends nothing to the hash chain: that is the
 * desktop's job, after a person has looked at the ink.
 */
export async function captureHandoff(
  db: Db,
  handoffId: string,
  png: Buffer,
  claimed: { ip?: string; userAgent?: string },
): Promise<void> {
  // Before disk: a dimension bomb must never be written down.
  assertSignaturePng(png);

  const [row] = await db
    .select()
    .from(signatureHandoffs)
    .where(eq(signatureHandoffs.id, handoffId))
    .limit(1);
  if (!row || row.state !== "pending" || row.expiresAt.getTime() < Date.now()) {
    throw new NotFoundError("That handoff is no longer open");
  }

  const key = `handoffs/${row.id}.png`;
  await putObject(key, png);

  await db
    .update(signatureHandoffs)
    .set({
      state: "captured",
      signatureKey: key,
      pngSha256: createHash("sha256").update(png).digest("hex"),
      capturedAt: new Date(),
      // Claims, never an actor.
      capturedIp: claimed.ip?.slice(0, 64) ?? null,
      capturedUserAgent: claimed.userAgent?.slice(0, 256) ?? null,
    })
    .where(and(eq(signatureHandoffs.id, row.id), eq(signatureHandoffs.state, "pending")));
}

interface HandoffStatus {
  id: string;
  state: "pending" | "captured" | "consumed" | "discarded";
  pngBase64?: string;
  capturedAt?: Date;
}

export async function handoffStatus(
  db: Db,
  token: string,
  handoffId: string,
  meta: ActionMeta,
): Promise<HandoffStatus> {
  const ctx = await requireActiveCeremony(db, token);
  await requireOtpSatisfied(db, ctx, meta);
  const row = await ownHandoff(db, ctx.recipient.id, handoffId);
  return {
    id: row.id,
    state: row.state as HandoffStatus["state"],
    // The ink, once captured, only to this recipient's own authenticated session (`ownHandoff`). Accepting
    // re-reads and re-checks the stored bytes.
    ...(row.state === "captured" && row.signatureKey ? { pngBase64: (await getObject(row.signatureKey)).toString("base64") } : {}),
    capturedAt: row.capturedAt ?? undefined,
  };
}

async function ownHandoff(db: DbOrTx, recipientId: string, handoffId: string) {
  const [row] = await db
    .select()
    .from(signatureHandoffs)
    .where(and(eq(signatureHandoffs.id, handoffId), eq(signatureHandoffs.recipientId, recipientId)))
    .limit(1);
  if (!row) throw new NotFoundError("Unknown handoff");
  return row;
}

export async function purgeExpiredHandoffs(db: Db): Promise<number> {
  const rows = await db
    .delete(signatureHandoffs)
    .where(and(eq(signatureHandoffs.state, "pending"), lt(signatureHandoffs.expiresAt, new Date())))
    .returning({ id: signatureHandoffs.id });
  return rows.length;
}


/**
 * Writes this one field and is deliberately not an adoption: adoptSignature would make the phone's bytes the
 * recipient's master, and every later field would fill from it past the only human check.
 */
export async function commitHandoff(
  db: Db,
  token: string,
  handoffId: string,
  meta: ActionMeta,
): Promise<FieldRow> {
  const ctx = await requireActiveCeremony(db, token);
  await requireOtpSatisfied(db, ctx, meta);
  const row = await ownHandoff(db, ctx.recipient.id, handoffId);
  if (row.state !== "captured" || !row.signatureKey || !row.pngSha256 || !row.capturedAt) {
    throw new ValidationError("There is nothing to accept yet");
  }

  // The bytes on disk must be the bytes that were accepted; a mismatch is never repaired silently.
  const bytes = await getObject(row.signatureKey);
  const actual = createHash("sha256").update(bytes).digest("hex");
  const a = Buffer.from(actual, "hex");
  const b = Buffer.from(row.pngSha256, "hex");
  if (!safeEqual(a, b)) {
    throw new ValidationError("The captured signature no longer matches what was delivered");
  }

  const field = await insertField(
    db,
    token,
    { fieldId: row.fieldId, signaturePng: bytes, signatureMode: "draw" },
    meta,
  );

  await db.transaction(async (tx) => {
    await appendEvent(tx, {
      documentId: ctx.doc.id,
      type: "handoff_captured",
      payload: {
        recipientId: ctx.recipient.id,
        handoffId: row.id,
        pngSha256: row.pngSha256!,
        capturedAt: row.capturedAt!.toISOString(),
        capturedIp: row.capturedIp,
        capturedUserAgent: row.capturedUserAgent,
      },
      // The desktop is the actor: the phone authenticated nothing.
      actor: actorOf(ctx.recipient, meta),
    });
    await tx
      .update(signatureHandoffs)
      .set({ state: "consumed" })
      .where(eq(signatureHandoffs.id, row.id));
  });

  return field;
}

/**
 * The row is kept and the rejection is chained: the human gate is the defence against injected ink, and it
 * must leave a trace.
 */
export async function discardHandoff(
  db: Db,
  token: string,
  handoffId: string,
  meta: ActionMeta,
): Promise<void> {
  const ctx = await requireActiveCeremony(db, token);
  await requireOtpSatisfied(db, ctx, meta);
  const row = await ownHandoff(db, ctx.recipient.id, handoffId);
  if (row.state !== "captured" || !row.pngSha256) {
    throw new ValidationError("There is nothing to discard");
  }
  await db.transaction(async (tx) => {
    await appendEvent(tx, {
      documentId: ctx.doc.id,
      type: "handoff_discarded",
      payload: {
        recipientId: ctx.recipient.id,
        handoffId: row.id,
        pngSha256: row.pngSha256!,
      },
      actor: actorOf(ctx.recipient, meta),
    });
    await tx
      .update(signatureHandoffs)
      .set({ state: "discarded" })
      .where(eq(signatureHandoffs.id, row.id));
  });
}
