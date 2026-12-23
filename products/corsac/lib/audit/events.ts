import { z } from "zod/v3";

export const EVENT_TYPES = [
  "created", "sent", "email_accepted", "email_delivered", "email_bounced", "email_suppressed",
  "link_opened", "viewed", "consent_accepted", "otp_requested", "otp_verified",
  "otp_failed", "recipient_authenticated", "access_code_failed", "access_code_set",
  "signature_adopted", "signature_reused", "signature_remembered",
  "signature_forgotten", "handoff_captured", "handoff_discarded",
  "field_completed", "field_cleared",
  "recipient_completed", "recipient_approved", "recipient_acknowledged", "recipient_updated", "recipient_delegated", "declined", "reminder_sent",
  "voided", "expired", "completed", "sealed", "timestamped", "timestamp_failed",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

const empty = z.object({}).strict();
const recipientRef = z.object({ recipientId: z.string() });
const contact = z.object({ name: z.string(), email: z.string() }).strict();
/** Must match `MailboxProof` in lib/ceremony/state.ts. */
const mailboxProofKind = z.enum(["code", "account"]);
/** Must match `MarkKind` in lib/ceremony/signature-identity.ts. Older events carry none: a signature. */
const markKind = z.enum(["signature", "initials"]);

// Payloads become hashed legal evidence, so an unknown key must never pass silently. Apply .strict() after
// .extend(), which defines the final key set.
export const eventPayloadSchemas: Record<EventType, z.ZodTypeAny> = {
  created: z.object({ kind: z.string(), distribution: z.string().optional() }).strict(),
  sent: recipientRef.extend({ email: z.string() }).strict(),
  email_accepted: recipientRef.extend({ emailType: z.string(), relay: z.string().optional() }).strict(),
  email_delivered: recipientRef.extend({ emailType: z.string() }).strict(),
  email_bounced: recipientRef.extend({ emailType: z.string(), bounceType: z.string().optional() }).strict(),
  // recipientId is optional: owner notices and other non-recipient mail can be suppressed too.
  email_suppressed: z.object({ recipientId: z.string().optional(), emailType: z.string(), reason: z.enum(["test_mode", "bounced", "complaint", "guest_no_email", "mail_off"]) }).strict(),
  link_opened: recipientRef.strict(),
  viewed: recipientRef.strict(),
  consent_accepted: recipientRef.extend({ consentTextVersion: z.number().int() }).strict(),
  otp_requested: z.object({ subject: z.string() }).strict(),
  otp_verified: z.object({ subject: z.string() }).strict(),
  otp_failed: z.object({ subject: z.string(), attempts: z.number().int() }).strict(), // one event per lockout
  // Never the access code, nor its hash.
  recipient_authenticated: recipientRef.extend({ method: z.enum(["access_code"]) }).strict(),
  access_code_failed: recipientRef.extend({ attempts: z.number().int() }).strict(), // one event per lockout
  access_code_set: recipientRef.extend({ reset: z.boolean() }).strict(),
  signature_adopted: recipientRef.extend({ mode: z.enum(["type", "draw", "upload"]) }).strict(),
  // A mark carried over from an earlier document is not a fresh adoption: recording it as one would claim this
  // person drew here, now. pngSha256 ties the event to the exact bytes applied; savedAt is when the mark was
  // made. Events without provedBy were all "code".
  signature_reused: recipientRef
    .extend({
      mode: z.enum(["type", "draw", "upload"]),
      pngSha256: z.string().length(64),
      savedAt: z.string(),
      consentTextVersion: z.number().int(),
      provedBy: mailboxProofKind.optional(),
      kind: markKind.optional(),
    })
    .strict(),
  // Consent to keep a signature beyond this document, and its withdrawal: both are the signer's own act and
  // belong in the chain.
  signature_remembered: recipientRef
    .extend({
      consentTextVersion: z.number().int(),
      pngSha256: z.string().length(64),
      provedBy: mailboxProofKind.optional(),
      kind: markKind.optional(),
    })
    .strict(),
  signature_forgotten: recipientRef.extend({ kind: markKind.optional() }).strict(),
  // A mark drawn on a second device and accepted in the verified desktop session. capturedIp and
  // capturedUserAgent are the phone's own claims, so they stay in the payload and never in the actor: the actor
  // is the desktop, the only participant that was authenticated. capturedAt is the phone's clock, because the
  // chain's own time is when the desktop committed.
  handoff_captured: recipientRef
    .extend({
      handoffId: z.string(),
      pngSha256: z.string().length(64),
      capturedAt: z.string(),
      capturedIp: z.string().nullable(),
      capturedUserAgent: z.string().nullable(),
    })
    .strict(),
  // Recorded, not erased: the human gate is the defence against injected ink, and it must leave a trace to be
  // shown to have worked.
  handoff_discarded: recipientRef
    .extend({ handoffId: z.string(), pngSha256: z.string().length(64) })
    .strict(),
  // value is required: recomputeFromLog cannot rebuild the presented state without it, and the public verify
  // page would fail on that document forever.
  field_completed: recipientRef.extend({ fieldId: z.string(), fieldType: z.string(), value: z.string() }).strict(),
  field_cleared: recipientRef.extend({ fieldId: z.string() }).strict(),
  recipient_completed: recipientRef.extend({ finishTextVersion: z.number().int().optional() }).strict(),
  // Their own events, not recipient_completed with a flag: the certificate must say what the person did, and a
  // signature is not an approval.
  recipient_approved: recipientRef.extend({ finishTextVersion: z.number().int().optional() }).strict(),
  recipient_acknowledged: recipientRef.extend({ finishTextVersion: z.number().int().optional() }).strict(),
  recipient_updated: z.object({ before: contact, after: contact }).strict(),
  // The recipient row keeps its id and fields; `from` and `to` are the identity before and after. Everything the
  // chain recorded under this recipientId before this event was done by `from`.
  recipient_delegated: recipientRef
    .extend({
      from: contact,
      to: contact,
      reason: z.string().min(1),
      // The hand-over deletes the signer's access code: the delegate meets the gate only once the sender sets a new
      // one.
      accessCodeCleared: z.boolean().optional(),
    })
    .strict(),
  // recipientId is optional: a decline can arrive where the recipient row is not resolvable.
  declined: z.object({ recipientId: z.string().optional(), reason: z.string().min(1) }).strict(),
  reminder_sent: recipientRef.extend({ reminderNumber: z.number().int() }).strict(),
  voided: z.object({ reason: z.string().optional() }).strict(),
  expired: empty,
  completed: empty,
  sealed: z.object({ revision: z.number().int(), sha256: z.string(), kind: z.string(), preSealSha256: z.string() }).strict(),
  timestamped: z.object({ revision: z.number().int(), sha256: z.string(), tsaUrl: z.string() }).strict(),
  timestamp_failed: z.object({ tsaUrls: z.array(z.string()), error: z.string() }).strict(),
};
