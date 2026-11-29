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
/** `MailboxProof` in lib/ceremony/state.ts. */
const mailboxProofKind = z.enum(["code", "account"]);
/** `MarkKind` in lib/ceremony/signature-identity.ts. Events from before initials were kept (0041) carry none: a signature. */
const markKind = z.enum(["signature", "initials"]);

// Every schema is .strict(): payloads become hashed legal evidence, so an
// unknown key is a bug (or worse), never something to pass through silently.
// .strict() is always applied AFTER .extend() — extending is what defines
// the final key set the strictness must cover.
export const eventPayloadSchemas: Record<EventType, z.ZodTypeAny> = {
  created: z.object({ kind: z.string(), distribution: z.string().optional() }).strict(),
  sent: recipientRef.extend({ email: z.string() }).strict(),
  email_accepted: recipientRef.extend({ emailType: z.string(), relay: z.string().optional() }).strict(),
  email_delivered: recipientRef.extend({ emailType: z.string() }).strict(),
  email_bounced: recipientRef.extend({ emailType: z.string(), bounceType: z.string().optional() }).strict(),
  // recipientId optional: owner notices and other non-recipient mail can be
  // suppressed too (§8 test mode, §9 bounce gating).
  email_suppressed: z.object({ recipientId: z.string().optional(), emailType: z.string(), reason: z.enum(["test_mode", "bounced", "mail_off"]) }).strict(),
  link_opened: recipientRef.strict(),
  viewed: recipientRef.strict(),
  consent_accepted: recipientRef.extend({ consentTextVersion: z.number().int() }).strict(),
  otp_requested: z.object({ subject: z.string() }).strict(),
  otp_verified: z.object({ subject: z.string() }).strict(),
  otp_failed: z.object({ subject: z.string(), attempts: z.number().int() }).strict(), // aggregated on lockout
  // The sender-shared access code (0029). Never the code, nor its hash.
  recipient_authenticated: recipientRef.extend({ method: z.enum(["access_code"]) }).strict(),
  access_code_failed: recipientRef.extend({ attempts: z.number().int() }).strict(), // aggregated on lockout
  access_code_set: recipientRef.extend({ reset: z.boolean() }).strict(),
  signature_adopted: recipientRef.extend({ mode: z.enum(["type", "draw", "upload"]) }).strict(),
  // A mark carried over from an earlier document is NOT a fresh adoption, and
  // recording it as one would let the chain claim this person drew here, now.
  // pngSha256 ties the event to the exact bytes applied; savedAt is when the
  // mark was originally made, which is the fact a reviewer actually wants.
  // provedBy is how the mailbox was proved (an emailed code, or the signer's
  // own signed-in account); events from before it was recorded were all "code".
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
  // Explicit consent to keep a signature beyond this document, and its
  // withdrawal. Both are the signer's own act and belong in the chain.
  signature_remembered: recipientRef
    .extend({
      consentTextVersion: z.number().int(),
      pngSha256: z.string().length(64),
      provedBy: mailboxProofKind.optional(),
      kind: markKind.optional(),
    })
    .strict(),
  signature_forgotten: recipientRef.extend({ kind: markKind.optional() }).strict(),
  // A mark drawn on a second device and ACCEPTED by the human in the verified
  // desktop session. capturedIp/capturedUserAgent are the phone's own claims
  // about itself — they sit in the payload, never in the actor slot, because
  // clientIp() reads a header the caller controls and the actor of this event
  // is the desktop, the only participant that was actually authenticated.
  // capturedAt is the phone's clock: without it the chain records when the
  // desktop committed, which is not when the ink was drawn.
  handoff_captured: recipientRef
    .extend({
      handoffId: z.string(),
      pngSha256: z.string().length(64),
      capturedAt: z.string(),
      capturedIp: z.string().nullable(),
      capturedUserAgent: z.string().nullable(),
    })
    .strict(),
  // A mark the human REJECTED. Recorded, not erased: the human gate is the
  // primary defence against injected ink, and a defence that leaves no trace
  // cannot be shown to have worked.
  handoff_discarded: recipientRef
    .extend({ handoffId: z.string(), pngSha256: z.string().length(64) })
    .strict(),
  // value is required: recomputeFromLog treats a missing value as fatal (it
  // cannot rebuild the presented state), so the write must carry it or the
  // public verify page 500s forever on that document.
  field_completed: recipientRef.extend({ fieldId: z.string(), fieldType: z.string(), value: z.string() }).strict(),
  field_cleared: recipientRef.extend({ fieldId: z.string() }).strict(),
  recipient_completed: recipientRef.extend({ finishTextVersion: z.number().int().optional() }).strict(),
  // An approver's "Approve" and a viewer's "I have read this". Each is its own
  // event rather than recipient_completed with a flag: the certificate must say
  // what the person actually did, and a signature is not an approval.
  recipient_approved: recipientRef.extend({ finishTextVersion: z.number().int().optional() }).strict(),
  recipient_acknowledged: recipientRef.extend({ finishTextVersion: z.number().int().optional() }).strict(),
  recipient_updated: z.object({ before: contact, after: contact }).strict(),
  // A signer handed their part to someone else (0028). The recipient row keeps
  // its id and fields; `from` and `to` are the identity before and after, and
  // the reason is the signer's own words. Everything the chain recorded under
  // this recipientId before this event was done by `from`.
  recipient_delegated: recipientRef
    .extend({
      from: contact,
      to: contact,
      reason: z.string().min(1),
      // The signer had an access code, which the hand-over deletes: the
      // delegate meets the gate only once the sender sets a new one.
      accessCodeCleared: z.boolean().optional(),
    })
    .strict(),
  // recipientId optional: a decline can arrive on flows where the recipient
  // row is not resolvable (the reason is the required evidence).
  declined: z.object({ recipientId: z.string().optional(), reason: z.string().min(1) }).strict(),
  reminder_sent: recipientRef.extend({ reminderNumber: z.number().int() }).strict(),
  voided: z.object({ reason: z.string().optional() }).strict(),
  expired: empty,
  completed: empty,
  sealed: z.object({ revision: z.number().int(), sha256: z.string(), kind: z.string(), preSealSha256: z.string() }).strict(),
  timestamped: z.object({ revision: z.number().int(), sha256: z.string(), tsaUrl: z.string() }).strict(),
  timestamp_failed: z.object({ tsaUrls: z.array(z.string()), error: z.string() }).strict(),
};
