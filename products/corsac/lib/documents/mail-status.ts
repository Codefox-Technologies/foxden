import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import { serverSetupUrl } from "@/lib/config/org";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents, jobOutbox } from "@/lib/db/schema";
import type { EmailBlock } from "@/lib/email/blocked";

/**
 * Read from the audit chain; nothing is stored. An invite handed to the provider that never got a receipt is
 * otherwise silent, so that absence gets a name: `no_receipt`.
 */

export const MAIL_EVENT_TYPES = [
  "email_accepted",
  "email_delivered",
  "email_bounced",
  "email_suppressed",
] as const;

/** Long enough that a slow provider is not reported as a problem: Resend answers in seconds. */
const DELIVERY_RECEIPT_GRACE_MINUTES = 15;

type MailState =
  | "delivered"
  /** The SMTP next hop returned 250. Acceptance, not delivery. */
  | "accepted"
  | "bounced"
  /** Held back, never sent. */
  | "suppressed"
  /** No receipt yet, still inside the grace window. */
  | "sending"
  /** No receipt, past the grace window. */
  | "no_receipt";

export interface MailStatus {
  state: MailState;
  /** Null while awaiting a mail event. */
  at: Date | null;
  /** Only with `suppressed`. `mail_off`: no mail backend. */
  reason: "test_mode" | "bounced" | "complaint" | "guest_no_email" | "mail_off" | null;
  emailType: string | null;
  /** For `sending` and `no_receipt`. */
  waitingMinutes: number | null;
}

interface MailStatusRecipient {
  id: string;
  documentId: string;
  sentAt: Date | null;
  lastRemindedAt?: Date | null;
}

const STATE_BY_TYPE: Record<string, MailState> = {
  email_accepted: "accepted",
  email_delivered: "delivered",
  email_bounced: "bounced",
  email_suppressed: "suppressed",
};

/**
 * Only recipients that were written to: a draft's rows and a later sequential stage are absent. Compared with
 * the latest message, not the first: a receipt older than `lastRemindedAt` says nothing about the reminder.
 */
interface MailStatusOptions {
  now?: Date;
  /** Tests set it, because `env()` is parsed once per process. */
  backend?: Env["EMAIL_BACKEND"];
}

export async function mailStatusFor(
  dbx: DbOrTx,
  rcps: MailStatusRecipient[],
  opts: MailStatusOptions = {},
): Promise<Map<string, MailStatus>> {
  const now = opts.now ?? new Date();
  const backend = opts.backend ?? env().EMAIL_BACKEND;
  const out = new Map<string, MailStatus>();
  if (rcps.length === 0) return out;

  const docIds = [...new Set(rcps.map((r) => r.documentId))];
  // The one thing today's config may decide: a message still in the outbox has no outcome yet, and with no
  // backend it will not leave. Anything past the worker is the chain's to say.
  const queued =
    backend === "none"
      ? new Set(
          (
            await dbx
              .select({ recipientId: sql<string | null>`${jobOutbox.payload}->>'recipientId'` })
              .from(jobOutbox)
              .where(
                and(
                  eq(jobOutbox.kind, "email.send"),
                  inArray(jobOutbox.status, ["pending", "running"]),
                  inArray(sql`${jobOutbox.payload}->>'documentId'`, docIds),
                ),
              )
          ).map((j) => j.recipientId),
        )
      : new Set<string | null>();
  const events = await dbx
    .select({
      type: auditEvents.type,
      payload: auditEvents.payload,
      createdAt: auditEvents.createdAt,
    })
    .from(auditEvents)
    .where(
      and(
        inArray(auditEvents.documentId, docIds),
        inArray(auditEvents.type, [...MAIL_EVENT_TYPES]),
      ),
    )
    .orderBy(asc(auditEvents.documentId), asc(auditEvents.seq));

  // Chain order is append order, so the last write per recipient wins.
  const latest = new Map<string, { type: string; payload: Record<string, unknown>; at: Date }>();
  for (const e of events) {
    const rid = e.payload.recipientId;
    if (typeof rid !== "string") continue; // owner notices carry no recipient
    latest.set(rid, { type: e.type, payload: e.payload, at: e.createdAt });
  }

  for (const r of rcps) {
    const event = latest.get(r.id);
    // A cc never carries `sentAt`, but its completion mail is in the chain, so `sentAt` alone would hide its
    // bounce.
    const remindedAt = r.lastRemindedAt ?? null;
    const outboundAt =
      r.sentAt && remindedAt && remindedAt > r.sentAt ? remindedAt : (r.sentAt ?? remindedAt);
    if (!outboundAt && !event) continue; // nothing sent, nothing to report

    // A receipt older than the latest message answers nothing.
    if (event && (!outboundAt || event.at >= outboundAt)) {
      out.set(r.id, {
        state: STATE_BY_TYPE[event.type] ?? "sending",
        at: event.at,
        reason:
          event.type === "email_suppressed" && typeof event.payload.reason === "string"
            ? (event.payload.reason as MailStatus["reason"])
            : null,
        emailType: typeof event.payload.emailType === "string" ? event.payload.emailType : null,
        waitingMinutes: null,
      });
      continue;
    }
    if (queued.has(r.id)) {
      out.set(r.id, { state: "suppressed", at: null, reason: "mail_off", emailType: null, waitingMinutes: null });
      continue;
    }
    const waitingMinutes = Math.floor((now.getTime() - outboundAt!.getTime()) / 60_000);
    // Only `resend` can produce a delivery receipt, so only there is silence news. `smtp` appends `email_accepted`
    // inline.
    const overdue = waitingMinutes >= DELIVERY_RECEIPT_GRACE_MINUTES && backend === "resend";
    out.set(r.id, {
      state: overdue ? "no_receipt" : "sending",
      at: null,
      reason: null,
      emailType: null,
      waitingMinutes,
    });
  }
  return out;
}

/** The states a sender should be told about without asking. */
export function isDeliveryConcern(s: MailStatus): boolean {
  return s.state === "no_receipt" || s.state === "bounced" || s.state === "suppressed";
}

/**
 * The `sent` events whose next mail outcome for that recipient is suppressed for `mail_off`. Read from the
 * record, so turning mail on or off later rewrites nothing. `chain` must be oldest first.
 */
export function sentNotEmailed(
  chain: readonly { id: string; type: string; payload: Record<string, unknown> }[],
): Set<string> {
  const awaiting = new Map<string, string>();
  const out = new Set<string>();
  for (const e of chain) {
    const rid = e.payload.recipientId;
    if (typeof rid !== "string") continue;
    if (e.type === "sent") awaiting.set(rid, e.id);
    else if (e.type === "reminder_sent") awaiting.delete(rid);
    else if ((MAIL_EVENT_TYPES as readonly string[]).includes(e.type)) {
      const sent = awaiting.get(rid);
      if (sent && e.type === "email_suppressed" && e.payload.reason === "mail_off") out.add(sent);
      awaiting.delete(rid);
    }
  }
  return out;
}

/** The instance had no mail backend. */
export function wasNotEmailed(s: MailStatus | undefined): boolean {
  return s?.reason === "mail_off";
}

export const mailOffNote = () =>
  "Mail is off on this instance, so nobody was emailed, and a one-time email code cannot arrive either. " +
  "The document is open for signature: the sender can use Copy signing link on the document page and pass each " +
  "link on themselves. To have Corsac send mail, " +
  (serverSetupUrl()
    ? "an Owner sets the email sender in Foxden Admin, under Connections"
    : "whoever runs the server runs `foxden email`") +
  "; then resend the invite.";

/** Said whatever became of the last email. */
export const BLOCK_LABEL: Record<EmailBlock, string> = {
  bounced: "Not emailed any more: this address bounced before",
  complaint: "Not emailed any more: this person reported an earlier email as spam",
};

/**
 * `block` is whether Corsac writes to the address now: the chain only knows what happened when the email went
 * out.
 */
export function mailStatusLabel(s: MailStatus, block: EmailBlock | null): string {
  if (block && s.state === "suppressed" && s.reason !== "mail_off") return BLOCK_LABEL[block];
  if (block === "complaint" && s.state === "bounced") return BLOCK_LABEL.complaint;
  switch (s.state) {
    case "delivered":
      return "Email delivered";
    case "accepted":
      return "Email accepted by the relay (delivery not confirmed)";
    case "bounced":
      return block ? "Email bounced: this address is not accepting mail" : "Email bounced, but this address can be tried again";
    case "suppressed":
      if (s.reason === "mail_off") return "Not emailed: mail was off when this went out";
      if (s.reason === "guest_no_email") return "Not emailed: the playground does not write to its guests";
      return s.reason === "test_mode"
        ? "Email suppressed (test mode): test-mode mail only goes to people with a Corsac account here"
        : "Not emailed: this address had bounced before. It is allowed again";
    case "sending":
      return "Sent: waiting for a delivery receipt";
    case "no_receipt":
      return `Sent ${s.waitingMinutes} minutes ago with no delivery receipt`;
  }
}
