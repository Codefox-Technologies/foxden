import { createHash, createHmac } from "node:crypto";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";
import { and, eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { signatureIdentities } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { deleteObject, getObject, putObject } from "@/lib/storage";
import type { AdoptionMode } from "@codefox/shared/signature/index.ts";
import { assertSignaturePng } from "./guards";

/**
 * Keyed by a peppered digest of the mailbox, never the address: a dump of this table does not say whose
 * handwriting it is, and rotating APP_SECRET orphans every row, as intended. Migration 0011 has the reasoning
 * and the GDPR position: read it before changing anything here.
 */

/**
 * Bump when the consent wording changes. The version agreed to is stored on the row, so a rewording never
 * claims consent to words the signer never saw.
 */
export const CONSENT_TEXT_VERSION = 1;

/** Without being used. */
export const RETENTION_DAYS = 365;

/** One of each. */
export type MarkKind = "signature" | "initials";

export type SavedMarks = Record<MarkKind, boolean>;

export const NOTHING_SAVED: SavedMarks = { signature: false, initials: false };

/** Never store the address. */
export function subjectDigest(email: string): string {
  return createHmac("sha256", env().APP_SECRET).update(email.trim().toLowerCase()).digest("hex");
}

interface SavedSignature {
  id: string;
  imageKey: string;
  imageSha256: string;
  adoptMode: AdoptionMode;
  lastUsedAt: Date;
}

const markOf = (email: string, kind: MarkKind) =>
  and(eq(signatureIdentities.subjectDigest, subjectDigest(email)), eq(signatureIdentities.kind, kind));

/** Callers must have proved the mailbox. */
export async function savedMarks(db: DbOrTx, email: string): Promise<SavedMarks> {
  const rows = await db
    .select({ kind: signatureIdentities.kind })
    .from(signatureIdentities)
    .where(eq(signatureIdentities.subjectDigest, subjectDigest(email)));
  return {
    signature: rows.some((r) => r.kind === "signature"),
    initials: rows.some((r) => r.kind === "initials"),
  };
}

/** Callers must have proved the mailbox. */
export async function findSavedSignature(
  db: DbOrTx,
  email: string,
  kind: MarkKind,
): Promise<SavedSignature | null> {
  const [row] = await db.select().from(signatureIdentities).where(markOf(email, kind)).limit(1);
  if (!row) return null;
  return {
    id: row.id,
    imageKey: row.imageKey,
    imageSha256: row.imageSha256,
    adoptMode: row.adoptMode as AdoptionMode,
    lastUsedAt: row.lastUsedAt,
  };
}

/** Throws on a mismatch rather than repairing: it would be ink nobody's consent covers. */
export async function readSavedSignature(saved: SavedSignature): Promise<Buffer> {
  const bytes = await getObject(saved.imageKey);
  const actual = createHash("sha256").update(bytes).digest("hex");
  const a = Buffer.from(actual, "hex");
  const b = Buffer.from(saved.imageSha256, "hex");
  if (!safeEqual(a, b)) {
    throw new Error(`saved signature ${saved.id} does not match its recorded digest`);
  }
  return bytes;
}

/** However it was made: it is only offered back to the mailbox that proved itself and saved it. */
export async function saveSignature(
  db: DbOrTx,
  args: {
    email: string;
    kind: MarkKind;
    png: Buffer;
    mode: AdoptionMode;
    verifiedAt: Date;
    originDocumentId: string;
    originRecipientId: string;
  },
): Promise<void> {
  assertSignaturePng(args.png);

  const digest = subjectDigest(args.email);
  const now = new Date();
  const id = newId("sid");
  const imageKey = `identities/${id}.png`;
  const imageSha256 = createHash("sha256").update(args.png).digest("hex");

  // Storage is write-once: a replacement gets a fresh key, and the old object is dropped after the row stops
  // pointing at it.
  const [previous] = await db
    .select({ id: signatureIdentities.id, imageKey: signatureIdentities.imageKey })
    .from(signatureIdentities)
    .where(markOf(args.email, args.kind))
    .limit(1);

  await putObject(imageKey, args.png);

  if (previous) {
    await db
      .update(signatureIdentities)
      .set({
        imageKey,
        imageSha256,
        adoptMode: args.mode,
        consentTextVersion: CONSENT_TEXT_VERSION,
        consentedAt: now,
        verifiedAt: args.verifiedAt,
        originDocumentId: args.originDocumentId,
        originRecipientId: args.originRecipientId,
        lastUsedAt: now,
        updatedAt: now,
      })
      .where(eq(signatureIdentities.id, previous.id));
    await deleteObject(previous.imageKey).catch(() => {});
    return;
  }

  await db.insert(signatureIdentities).values({
    id,
    subjectDigest: digest,
    kind: args.kind,
    imageKey,
    imageSha256,
    adoptMode: args.mode,
    consentTextVersion: CONSENT_TEXT_VERSION,
    consentedAt: now,
    verifiedAt: args.verifiedAt,
    originDocumentId: args.originDocumentId,
    originRecipientId: args.originRecipientId,
    lastUsedAt: now,
    useCount: 0,
  });
}

/** Only after a reuse actually lands. */
export async function markSavedSignatureUsed(db: DbOrTx, id: string): Promise<void> {
  const now = new Date();
  const [row] = await db
    .select({ useCount: signatureIdentities.useCount })
    .from(signatureIdentities)
    .where(eq(signatureIdentities.id, id))
    .limit(1);
  if (!row) return;
  await db
    .update(signatureIdentities)
    .set({ lastUsedAt: now, updatedAt: now, useCount: row.useCount + 1 })
    .where(eq(signatureIdentities.id, id));
}

/**
 * A hard delete of row and bytes: a flag would leave the handwriting on disk. With no kind named, every mark
 * the mailbox holds (scripts/erase-recipient.ts).
 */
export async function forgetSignature(db: DbOrTx, email: string, kind?: MarkKind): Promise<boolean> {
  const rows = await db
    .select({ id: signatureIdentities.id, imageKey: signatureIdentities.imageKey })
    .from(signatureIdentities)
    .where(kind ? markOf(email, kind) : eq(signatureIdentities.subjectDigest, subjectDigest(email)));
  for (const row of rows) {
    await db.delete(signatureIdentities).where(eq(signatureIdentities.id, row.id));
    await deleteObject(row.imageKey).catch(() => {});
  }
  return rows.length > 0;
}
