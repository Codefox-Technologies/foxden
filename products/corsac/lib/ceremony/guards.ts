import { and, eq, isNull } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import type { DbOrTx } from "@/lib/db/client";
import { fields, recipients } from "@/lib/db/schema";
import { accessCodeSubject } from "@/lib/access-code";
import { isOtpVerified } from "@/lib/otp";
import { ObjectExistsError, objectExists, putObject } from "@/lib/storage";
import { emitWebhookEvent } from "@/lib/webhooks/emit";
import { ConsentRequiredError, NotFoundError, OtpRequiredError, ValidationError } from "./errors";
import {
  accessCodeRequiredFor,
  type CeremonyContext,
  type FieldRow,
  hasConsented,
  otpRequiredFor,
  type ProofInputs,
  type RecipientRow,
} from "./state";

/** Routes import from actions.ts, never from here. */

export interface ActionMeta extends ProofInputs {
  ip?: string;
  userAgent?: string;
}

export const MAX_SIGNATURE_BYTES = 200 * 1024;

export function actorOf(recipient: RecipientRow, meta: ActionMeta, authMethod?: string) {
  return {
    name: recipient.name,
    email: recipient.email,
    authMethod,
    ip: meta.ip,
    userAgent: meta.userAgent,
  };
}

export async function requireAccessCode(
  tx: DbOrTx,
  ctx: CeremonyContext,
  meta: ActionMeta = {},
): Promise<void> {
  if (!accessCodeRequiredFor(ctx.recipient)) return;
  if (!(await isOtpVerified(tx, accessCodeSubject(ctx.recipient.signingToken!), meta.otpSession)))
    throw new OtpRequiredError("Enter the access code the sender gave you before continuing");
}

export async function requireOtpSatisfied(
  tx: DbOrTx,
  ctx: CeremonyContext,
  meta: ActionMeta = {},
): Promise<void> {
  await requireAccessCode(tx, ctx, meta);
  if (!otpRequiredFor(ctx.doc, ctx.recipient)) return;
  if (!(await isOtpVerified(tx, ctx.recipient.signingToken!, meta.otpSession)))
    throw new OtpRequiredError("Verify the code emailed to you before continuing");
}

export async function requireConsent(tx: DbOrTx, ctx: CeremonyContext): Promise<void> {
  if (!(await hasConsented(tx, ctx.doc.id, ctx.recipient.id)))
    throw new ConsentRequiredError("Accept the e-signature consent before signing");
}

/** viewedAt is set once; the conditional update makes the event race-safe. */
export async function markViewed(tx: DbOrTx, ctx: CeremonyContext, meta: ActionMeta): Promise<void> {
  if (ctx.recipient.viewedAt) return;
  const viewedAt = new Date();
  const rows = await tx
    .update(recipients)
    .set({ viewedAt })
    .where(and(eq(recipients.id, ctx.recipient.id), isNull(recipients.viewedAt)))
    .returning({ id: recipients.id });
  if (rows.length === 0) return;
  await appendEvent(tx, {
    documentId: ctx.doc.id,
    type: "viewed",
    payload: { recipientId: ctx.recipient.id },
    actor: actorOf(ctx.recipient, meta),
  });
  // A delegation clears viewedAt: the new person's view is an event of its own.
  await emitWebhookEvent(
    tx,
    "recipient.viewed",
    ctx.doc,
    { recipientId: ctx.recipient.id, name: ctx.recipient.name, email: ctx.recipient.email },
    { occurrence: ctx.recipient.delegatedAt ? String(ctx.recipient.delegatedAt.getTime()) : undefined },
  );
  ctx.recipient = { ...ctx.recipient, viewedAt };
}

export { ownerEmailOf } from "@/lib/documents/service";

/** The field must be in this ceremony's document, belong to this signer and be writable. */
export async function ownEditableField(
  tx: DbOrTx,
  ctx: CeremonyContext,
  fieldId: string,
): Promise<FieldRow> {
  const [field] = await tx.select().from(fields).where(eq(fields.id, fieldId)).limit(1);
  if (!field || field.documentId !== ctx.doc.id)
    throw new NotFoundError(`field not found: ${fieldId}`);
  if (field.recipientId !== ctx.recipient.id)
    throw new ValidationError("This field belongs to another signer");
  if (field.readOnly) throw new ValidationError("This field is read-only");
  return field;
}

// Checked at sign time, where the signer can retry. At seal time the ceremony has already committed
// `completed`, and an image pdf-lib cannot embed would leave the document unsealable forever.
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The byte cap does not bound the decoded size: a 150 KB PNG that declares 20000x20000 decodes to 1.6 GB and
 * takes the seal worker with it.
 */
const MAX_SIGNATURE_EDGE = 4096;
const MAX_SIGNATURE_PIXELS = 4_000_000;

export function assertSignaturePng(png: Buffer): void {
  if (png.length === 0) throw new ValidationError("The signature image is empty");
  if (png.length > MAX_SIGNATURE_BYTES)
    throw new ValidationError("Signature image is larger than 200 KB");
  if (png.length < PNG_MAGIC.length || !png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC))
    throw new ValidationError("The signature image must be a PNG");
  // IHDR is the first chunk and fixed-width: width at 16, height at 20.
  if (png.length < 24) throw new ValidationError("The signature image is truncated");
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width === 0 || height === 0)
    throw new ValidationError("The signature image has no dimensions");
  if (width > MAX_SIGNATURE_EDGE || height > MAX_SIGNATURE_EDGE)
    throw new ValidationError("The signature image is too large to embed");
  if (width * height > MAX_SIGNATURE_PIXELS)
    throw new ValidationError("The signature image is too large to embed");
}

/** Storage is write-once: signatures/<id>-<n>.png. */
export async function storeVersionedPng(id: string, bytes: Buffer): Promise<string> {
  for (let n = 1; n < 10_000; n++) {
    const key = `signatures/${id}-${n}.png`;
    if (await objectExists(key)) continue;
    try {
      await putObject(key, bytes);
      return key;
    } catch (e) {
      if (!(e instanceof ObjectExistsError)) throw e; // lost a write race: try the next n
    }
  }
  throw new Error(`could not find a free signature key for ${id}`);
}

/** The highest n is the current adoption. */
export async function latestAdoptionKey(recipientId: string): Promise<string | null> {
  return (await listVersionedKeys(recipientId)).at(-1) ?? null;
}

/** The purge uses this to reach the master adoptions no database column points at. */
export async function listVersionedKeys(id: string): Promise<string[]> {
  const keys: string[] = [];
  for (let n = 1; ; n++) {
    const key = `signatures/${id}-${n}.png`;
    if (!(await objectExists(key))) return keys;
    keys.push(key);
  }
}
