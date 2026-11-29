import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents, jobOutbox } from "@/lib/db/schema";

/**
 * What happened to the mail we sent a recipient, read back out of the audit
 * chain (spec §7 — the chain is the only record; nothing new is stored).
 *
 * The gap this closes: an invite that was handed to the provider but never
 * produced a delivery receipt is *silent*. `sent` is in the chain, the
 * dashboard shows "Sent", and the absence of `email_delivered` is visible
 * only to someone reading the audit log line by line. Naming that absence —
 * `no_receipt` — is what turns it into something a sender (or a triaging
 * agent, via pending_actions) can act on.
 *
 * The four terminal mail events are appended by the send job
 * (`email_accepted` on the smtp path, `email_suppressed` for the bounce and
 * test-mode gates and for an instance with mail off) and by the Resend webhook (`email_delivered`,
 * `email_bounced`).
 */

export const MAIL_EVENT_TYPES = [
  "email_accepted",
  "email_delivered",
  "email_bounced",
  "email_suppressed",
] as const;

/**
 * How long a message may sit without a receipt before we call it out. Resend
 * delivers (and webhooks back) in seconds; a quarter of an hour is long
 * enough that a slow provider is never reported as a problem, short enough
 * that a sender learns about a black hole while the deal is still warm.
 */
export const DELIVERY_RECEIPT_GRACE_MINUTES = 15;

export type MailState =
  /** Provider confirmed delivery to the recipient's mail server. */
  | "delivered"
  /** SMTP next hop returned 250. Acceptance, not delivery (§7 honesty). */
  | "accepted"
  | "bounced"
  /** Never sent: the test-mode or bounce gate held it back. */
  | "suppressed"
  /** Handed off, no receipt yet, still inside the grace window. */
  | "sending"
  /** Handed off, no receipt, past the grace window. The silent failure. */
  | "no_receipt";

export interface MailStatus {
  state: MailState;
  /** When the mail event landed; null while awaiting one. */
  at: Date | null;
  /** `suppressed` only. `mail_off`: no mail backend, as on a fresh `foxden init`. */
  reason: "test_mode" | "bounced" | "mail_off" | null;
  /** invite / reminder / your_turn / … — null while awaiting a receipt. */
  emailType: string | null;
  /** Minutes since the message went out, for `sending` and `no_receipt`. */
  waitingMinutes: number | null;
}

/** The recipient columns this read needs — any row shape carrying them fits. */
export interface MailStatusRecipient {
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
 * Mail status for every recipient that has actually been written to — one
 * with an outbound timestamp (`sentAt`, or `lastRemindedAt` for a cc that
 * never gets one) or a mail event in the chain. A draft's rows and a later
 * sequential stage are absent from the map: nothing was sent to them, so
 * there is nothing to report.
 *
 * The comparison is against the LATEST message, not the first: a reminder
 * re-opens the question, so a delivery receipt older than `lastRemindedAt`
 * says nothing about the nudge that just went out.
 */
export interface MailStatusOptions {
  /** Evaluation time; defaults to now. */
  now?: Date;
  /** Defaults to the configured backend; tests set it because `env()` is parsed once per process. */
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
  // The one thing today's config may decide: a message still in the outbox has
  // no outcome in the chain yet, and with no backend it is not going to leave.
  // Anything already past the worker is the chain's to say, never the config's.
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
    // A cc is written to at completion and never carries `sentAt` — send and
    // void both skip those rows — but completion mail IS enqueued under their
    // recipientId, so their bounce is in the chain. Keying "was anything sent"
    // on sentAt alone hid exactly the silence this module exists to end.
    const remindedAt = r.lastRemindedAt ?? null;
    const outboundAt =
      r.sentAt && remindedAt && remindedAt > r.sentAt ? remindedAt : (r.sentAt ?? remindedAt);
    if (!outboundAt && !event) continue; // nothing sent, nothing to report

    // Report the event unless a newer message has gone out since: a reminder
    // re-opens the question, so a receipt older than the nudge answers nothing.
    if (event && (!outboundAt || event.at >= outboundAt)) {
      out.set(r.id, {
        state: STATE_BY_TYPE[event.type] ?? "sending",
        at: event.at,
        reason:
          event.type === "email_suppressed" && typeof event.payload.reason === "string"
            ? (event.payload.reason as "test_mode" | "bounced")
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
    // Only a backend that can PRODUCE a receipt may be accused of withholding
    // one. `resend` reports delivery through /api/hooks/email, so silence there
    // is real news; `smtp` appends `email_accepted` inline on the next-hop 250,
    // so a message that got through is never receiptless.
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

/** True for the states a sender should be told about without being asked. */
export function isDeliveryConcern(s: MailStatus): boolean {
  return s.state === "no_receipt" || s.state === "bounced" || s.state === "suppressed";
}

/**
 * The `sent` events in a chain that never became an email: each one's next
 * mail outcome for that recipient is `email_suppressed` for `mail_off`. Read
 * from what was recorded, so turning mail on or off later rewrites nothing. A
 * later reminder closes the question, because its outcome is the reminder's.
 * `chain` is oldest first; recipient ids are unique, so documents may share it.
 */
export function sentNotEmailed(
  chain: readonly { id: string; type: string; payload: Record<string, unknown> }[],
): Set<string> {
  const awaiting = new Map<string, string>(); // recipient id -> its `sent` event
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

/** This recipient was never emailed because the instance had no mail backend. */
export function wasNotEmailed(s: MailStatus | undefined): boolean {
  return s?.reason === "mail_off";
}

/** What an agent is told while mail is off: the document page's banner, in words. */
export const MAIL_OFF_NOTE =
  "Mail is off on this instance, so nobody was emailed, and a one-time email code cannot arrive either. " +
  "The document is open for signature: the sender can use Copy signing link on the document page and pass each " +
  "link on themselves. To have Corsac send mail, whoever runs the server runs `foxden email`; then resend the invite.";

/** One line of plain English, shared by the dashboard and the MCP triage read. */
export function mailStatusLabel(s: MailStatus): string {
  switch (s.state) {
    case "delivered":
      return "Email delivered";
    case "accepted":
      return "Email accepted by the relay (delivery not confirmed)";
    case "bounced":
      return "Email bounced: this address is not accepting mail";
    case "suppressed":
      if (s.reason === "mail_off") return "Not emailed: mail was off when this went out";
      return s.reason === "test_mode"
        ? "Email suppressed (test mode): test-mode mail only goes to people with a Corsac account here"
        : "Email suppressed: this address bounced before";
    case "sending":
      return "Sent: waiting for a delivery receipt";
    case "no_receipt":
      return `Sent ${s.waitingMinutes} minutes ago with no delivery receipt`;
  }
}
