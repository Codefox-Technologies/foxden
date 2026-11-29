import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import nodemailer from "nodemailer";
import {
  createMailTransport,
  MAIL_OFF_COPY,
  type MailMessage as SharedMailMessage,
  type SendResult,
} from "@codefox/shared/email/transport.ts";
import { formatSender } from "@codefox/shared/email/envelope.ts";
import { env } from "@/lib/config/env";
import { orgName } from "@/lib/config/org";

/**
 * Email transport seam — the switch, the outcomes and the injectable
 * factories live in `@codefox/shared/email/transport`; this file is
 * Pampas' configuration of it (env reads, From, correlation tags, the
 * EMAIL_FILE_DIR seam, Resend fan-out) and the nodemailer SMTP driver,
 * which stays in the product so the shared package needs no peer dep.
 * Resend goes through the shared REST driver.
 */

export interface MailMessage extends SharedMailMessage {
  /** §8: a validated bare addr-spec (never a display name) — callers validate before setting. */
  replyTo?: string;
  responseId?: string;
  deliveryId?: string;
}

export type { SendResult };

/** EMAIL_FILE_DIR seam: dir already mkdir'd this process (recursive mkdir once). */
let fileDirMade: string | undefined;

function fromAddress(): string {
  const e = env();
  if (e.EMAIL_FROM) return e.EMAIL_FROM;
  return formatSender(orgName(), `forms@${new URL(e.BASE_URL).hostname}`);
}

const transport = createMailTransport<MailMessage>({
  config: () => env(),
  fromAddress,
  tagsFor: (msg) => [
    ...(msg.responseId ? [{ name: "response_id", value: msg.responseId }] : []),
    ...(msg.deliveryId ? [{ name: "delivery_id", value: msg.deliveryId }] : []),
    { name: "email_type", value: msg.emailType },
  ],
  smtpFactory: (smtpUrl) => nodemailer.createTransport(smtpUrl),
  // Resend's API never accepts a comma-joined address string; sendMail's
  // callers build fan-out `to` that way for nodemailer, so split it back.
  resendFanOut: true,
  // The file mailbox the e2e and integration suites read: what lands there counts as sent (mailConfigured).
  captured: () => Boolean(env().EMAIL_FILE_DIR),
  onSuppressed: (msg) => {
    // Test seam only: html omitted, sync IO acceptable on the `none` backend.
    const e = env();
    if (!e.EMAIL_FILE_DIR) return;
    if (fileDirMade !== e.EMAIL_FILE_DIR) {
      mkdirSync(e.EMAIL_FILE_DIR, { recursive: true });
      fileDirMade = e.EMAIL_FILE_DIR;
    }
    appendFileSync(
      join(e.EMAIL_FILE_DIR, "mailbox.jsonl"),
      JSON.stringify({ at: new Date().toISOString(), to: msg.to, ...(msg.replyTo ? { replyTo: msg.replyTo } : {}), subject: msg.subject, text: msg.text, emailType: msg.emailType }) + "\n",
    );
  },
});

/** backend `none`: every suppressed message, newest last. */
export const sentMailbox = transport.sentMailbox;
export const clearSentMailbox = transport.clearSentMailbox;
export const setSmtpFactoryForTests = transport.setSmtpFactoryForTests;
export const setResendFactoryForTests = transport.setResendFactoryForTests;

/** What a delivery, an invite or a resume request records when no mail service is set up: the suite's one sentence. */
export const MAIL_OFF = MAIL_OFF_COPY;

/**
 * Whether a message handed to sendMail reaches anyone (the shared `mailConfigured`): a real backend, or the file
 * mailbox the test suites read. A fresh install's `none` backend sends nothing, so every caller that would
 * otherwise say "sent" asks this first and says so instead.
 */
export function mailConfigured(): boolean {
  return transport.configured();
}

export function sendMail(msg: MailMessage): Promise<SendResult> {
  return transport.sendMail(msg);
}
