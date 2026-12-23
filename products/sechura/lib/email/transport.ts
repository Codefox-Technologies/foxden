import { composeEmail } from "@codefox/shared/email/compose.ts";
import { formatSender, unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";
import { productEmailBrand, resolveEmailBrand } from "@codefox/shared/email/shell.ts";
import { workspaceName, workspaceBrand } from "@/lib/in-admin";
import nodemailer from "nodemailer";
import { createMailTransport, type MailMessage } from "@codefox/shared/email/transport.ts";
import { env } from "@/lib/config/env";
import { PRODUCT_NAME } from "@/lib/product";

/**
 * With EMAIL_BACKEND=none (the default) the shared transport keeps every suppressed message in memory,
 * sign-in links included. Only the newest are kept here.
 */
export const MAX_SUPPRESSED_KEPT = 1_000;

const transport = createMailTransport<MailMessage>({
  captured: () => process.env.NODE_ENV === "test" && process.env.SECHURA_TEST_CAPTURE_MAIL === "1",
  onSuppressed: () => {
    if (process.env.NODE_ENV === "production") return transport.clearSentMailbox();
    const box = transport.sentMailbox;
    if (box.length > MAX_SUPPRESSED_KEPT) box.splice(0, box.length - MAX_SUPPRESSED_KEPT);
  },
  config: () => env(),
  fromAddress: () => env().EMAIL_FROM ?? formatSender(`${workspaceName(env().ORG_NAME)} ${PRODUCT_NAME}`, `work@${new URL(env().BASE_URL).hostname}`),
  tagsFor: (msg) => [{ name: "email_type", value: msg.emailType }],
  // nodemailer's own limits are two minutes to connect and ten of silence, and one stuck send holds the default queue.
  smtpFactory: (url) => nodemailer.createTransport({ url, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000 }),
  resendFactory: () => { throw new Error("Resend is not configured for this product"); },
});

export function prepareMail(message: MailMessage): MailMessage {
  const org = workspaceName(env().ORG_NAME);
  const brand = resolveEmailBrand({ ...workspaceBrand(), name: org }, productEmailBrand("sechura", { name: PRODUCT_NAME }));
  const body = composeEmail({ brand, title: message.subject, body: [{ text: message.text, html: message.html }] });
  return {
    ...message,
    html: body.html,
    text: body.text.trimEnd(),
    ...(message.emailType.startsWith("digest_") ? { headers: unsubscribeHeaders(env().BASE_URL + "/settings/notifications") } : {}),
  };
}

export const sendMail = (message: MailMessage) => transport.deliver(prepareMail(message));
export const mailConfigured = transport.configured;
export const sentMailbox = transport.sentMailbox;
export const clearSentMailbox = transport.clearSentMailbox;
