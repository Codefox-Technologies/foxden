import nodemailer from "nodemailer";
import {
  createMailTransport,
  type MailMessage as SharedMailMessage,
  type SendResult,
} from "@codefox/shared/email/transport.ts";
import { formatSender } from "@codefox/shared/email/envelope.ts";
import { env } from "@/lib/config/env";
import { orgName } from "@/lib/config/org";

/**
 * Email transport seam — the switch, the outcomes and the injectable
 * factories live in `@codefox/shared/email/transport`; this file is
 * Corsac's configuration of it (env reads, From, correlation tags) and
 * the nodemailer SMTP driver, which stays in the product so the shared
 * package needs no peer dep. Resend goes through the shared REST driver.
 */

export interface MailMessage extends SharedMailMessage {
  documentId?: string;
  recipientId?: string;
}

export type { SendResult };

function fromAddress(): string {
  const e = env();
  if (e.EMAIL_FROM) return e.EMAIL_FROM;
  return formatSender(orgName(), `corsac@${new URL(e.BASE_URL).hostname}`);
}

const transport = createMailTransport<MailMessage>({
  config: () => env(),
  fromAddress,
  tagsFor: (msg) => [
    ...(msg.documentId ? [{ name: "document_id", value: msg.documentId }] : []),
    ...(msg.recipientId ? [{ name: "recipient_id", value: msg.recipientId }] : []),
    { name: "email_type", value: msg.emailType },
  ],
  smtpFactory: (smtpUrl) => nodemailer.createTransport(smtpUrl),
});

/** backend `none`: every suppressed message, newest last. */
export const sentMailbox = transport.sentMailbox;
export const clearSentMailbox = transport.clearSentMailbox;
export const setSmtpFactoryForTests = transport.setSmtpFactoryForTests;
export const setResendFactoryForTests = transport.setResendFactoryForTests;

export function sendMail(msg: MailMessage): Promise<SendResult> {
  return transport.sendMail(msg);
}
