/**
 * The driver is loaded at the first send, so a build without it still starts. SMTP has no idempotency key,
 * so a retry after a reply that never arrived can send twice.
 */
import { finishMail } from "@codefox/shared/email/envelope.ts";
import type { SmtpFactory, SmtpMailOptions, SmtpTransportLike } from "@codefox/shared/email/transport.ts";

/** Named here and not imported, so the build passes without the package and the delivery lane finds it once installed. */
const DRIVER = "nodemailer";

let factory: SmtpFactory | null = null;

async function smtpFactory(): Promise<SmtpFactory> {
  if (factory) return factory;
  let driver: { createTransport(url: string): SmtpTransportLike };
  try {
    const mod = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ DRIVER)) as { default?: typeof driver } & typeof driver;
    driver = mod.default ?? mod;
  } catch {
    throw new Error("Mail by SMTP needs the nodemailer package, which this build of Library does not include yet: set RESEND_API_KEY instead, or add nodemailer to Library's dependencies.");
  }
  factory = (url) => driver.createTransport(url);
  return factory;
}

export interface SmtpMail {
  to: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
  replyTo?: string;
}

/** Sends one message through the server `smtpUrl` names; resolves when it accepted it, or throws to be tried again. */
export async function sendBySmtp(config: { smtpUrl: string; from: string }, mail: SmtpMail): Promise<void> {
  // The suite's finish (`finishMail`): a subject on one line, and the headers that say a machine sent it.
  const finished = finishMail(mail);
  const message: SmtpMailOptions = {
    from: config.from,
    to: mail.to,
    subject: finished.subject,
    text: finished.text,
    html: mail.html,
    ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
    headers: finished.headers,
  };
  await (await smtpFactory())(config.smtpUrl).sendMail(message);
}
