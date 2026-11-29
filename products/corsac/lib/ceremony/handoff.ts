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
 * "Sign on your phone."
 *
 * A handoff row is a CAPABILITY, and a weak one on purpose. Anyone who can see
 * the desktop screen can photograph the QR — that is what a QR is for — so the
 * design assumes the pair code is public the moment it is drawn:
 *
 *   1. A resolved handoff can do exactly one thing: upload one PNG for one
 *      field of one document. It cannot read the document, cannot sign,
 *      cannot enumerate, and cannot be replayed.
 *   2. What the phone delivers is a PROPOSAL. It becomes a signature only
 *      when the human in the verified desktop session accepts it.
 *   3. The phone never writes to the hash chain. Every event here is appended
 *      by the desktop, with the desktop's actor. The phone's self-reported IP
 *      and user agent ride the PAYLOAD as claims — putting them in the actor
 *      slot would let a screen-photographer write their choice of IP into
 *      legally binding evidence, because clientIp() is a header they control.
 */

/** ~71 bits. The earlier 8-char code leaned on a per-IP limiter an attacker turns off with a header. */
const PAIR_CODE_LENGTH = 12;
const pairCode = () => randomId(PAIR_CODE_LENGTH, alphabet);

/** Short enough that a stale code on a screen is useless, long enough to walk to your phone. */
const TTL_MS = 10 * 60 * 1000;

/** Durable, per-handoff. At the cap the row dies rather than the request being throttled. */
const MAX_FAILED_RESOLVES = 5;

export interface MintedHandoff {
  id: string;
  url: string;
  expiresAt: Date;
}

/**
 * The phone leg carries a legally binding artifact over a link the signer
 * reads off a screen. Over plain http that link, and the PNG on it, are
 * readable and rewritable by anything on the path — so the feature simply
 * does not exist without TLS, rather than existing weakly.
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

    // One live handoff per recipient: a screen showing two codes is two
    // capabilities outstanding for no gain.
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

/** What the phone is allowed to know: nothing about the document. */
export interface ResolvedHandoff {
  id: string;
  kind: "signature" | "initials";
  expiresAt: Date;
}

/**
 * Pair code -> a handoff the phone may deliver to. Deliberately says the same
 * thing for "no such code", "expired", and "already used": a phone holding a
 * guessed code must not learn which guesses were close.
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

/** Count a wrong guess against the code the guesser aimed at, durably. */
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
 * The phone's upload. Stores the bytes and records the phone's self-reported
 * metadata as a CLAIM on the row. Appends NOTHING to the hash chain — that is
 * the desktop's job, after a human has looked at the ink.
 */
export async function captureHandoff(
  db: Db,
  handoffId: string,
  png: Buffer,
  claimed: { ip?: string; userAgent?: string },
): Promise<void> {
  // Before disk, not after: a dimension bomb must never be written down.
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
      // Claims. Never an actor. See the header comment.
      capturedIp: claimed.ip?.slice(0, 64) ?? null,
      capturedUserAgent: claimed.userAgent?.slice(0, 256) ?? null,
    })
    .where(and(eq(signatureHandoffs.id, row.id), eq(signatureHandoffs.state, "pending")));
}

/** What the desktop is shown while it waits, and what it decides on. */
export interface HandoffStatus {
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
    // The ink itself, once captured: "check it before you accept" needs something to check. Only to this
    // recipient's own authenticated session (`ownHandoff`), and accepting re-reads and re-checks the stored bytes.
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

/** Delete every handoff that has aged out. Called by the ops sweep. */
export async function purgeExpiredHandoffs(db: Db): Promise<number> {
  const rows = await db
    .delete(signatureHandoffs)
    .where(and(eq(signatureHandoffs.state, "pending"), lt(signatureHandoffs.expiresAt, new Date())))
    .returning({ id: signatureHandoffs.id });
  return rows.length;
}


/**
 * The human gate. The desktop signer has looked at the proposed ink and
 * accepted it, so it becomes a signature — on THIS field only.
 *
 * Deliberately NOT an adoption: `insertField` with an inline PNG writes the
 * field and nothing else. Routing this through adoptSignature would call
 * storeVersionedPng and promote the phone's bytes to the recipient's MASTER,
 * and every later field would then auto-fill from it — one accepted forgery
 * contaminating the whole document, past the only human check.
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

  // The bytes on disk must be the bytes that were accepted. A mismatch means
  // the object changed under us, which is not a condition to repair silently.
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
      // The DESKTOP is the actor. The phone authenticated nothing.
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
 * The human said no. The row is kept and the rejection is chained: the human
 * gate is the primary defence against injected ink, and a defence that leaves
 * no trace cannot afterwards be shown to have worked.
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

export { MAX_FAILED_RESOLVES, PAIR_CODE_LENGTH, TTL_MS };
