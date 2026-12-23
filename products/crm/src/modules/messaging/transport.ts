import { inferEmailBackend } from "@codefox/shared/env";
import { finishMail } from "@codefox/shared/email/envelope.ts";
import { ResendError, sendResendEmail } from "@codefox/shared/email/resend.ts";
import { env } from "@/config/env";
import { mailsOnlyVisitor, offOnPlayground } from "@/config/playground";
import { smtpSend, type SmtpMail } from "./smtp";

/**
 * Every mail Fennec sends leaves through `sendMail`. Resend when `RESEND_API_KEY` is set, else SMTP when
 * `SMTP_URL` is, else nothing and `features.email()` is false. Who is mailed is not decided here.
 */
type OutgoingMail = SmtpMail;

interface MailConfig {
  RESEND_API_KEY?: string;
  SMTP_URL?: string;
}

const boxConfig = (): MailConfig => ({ RESEND_API_KEY: env().RESEND_API_KEY, SMTP_URL: env().SMTP_URL });

/** Null is no outbound mail. Fennec has no `EMAIL_BACKEND` key: the credential that is set decides. */
export function mailTransport(config: MailConfig = boxConfig()): "resend" | "smtp" | null {
  const backend = inferEmailBackend({ RESEND_API_KEY: config.RESEND_API_KEY, SMTP_URL: config.SMTP_URL });
  return backend === "none" ? null : backend;
}

/**
 * Resolves with the provider's id where it gives one (Resend's, which its delivery webhook reports
 * against). Throws when the transport refuses it or none is set.
 */
export async function sendMail(mail: OutgoingMail, config: MailConfig = boxConfig()): Promise<{ id: string | null }> {
  // On the playground mail goes to the visitor's own address only, whatever asked for it: nothing may mail a
  // stranger from our domain.
  const e = env();
  if (e.PLAYGROUND_MODE === "on" && !mailsOnlyVisitor(e.PLAYGROUND_VISITOR_EMAIL ?? "", mail.to)) {
    throw new Error(offOnPlayground("Mail to anyone but you"));
  }
  // The Resend driver applies `finishMail` itself; SMTP gets it here.
  const { byPerson, ...finished } = finishMail(mail, { byPerson: mail.byPerson });
  switch (mailTransport(config)) {
    case "resend": {
      try {
        const { id } = await sendResendEmail(
          {
            from: finished.from,
            to: finished.to,
            subject: finished.subject,
            html: finished.html,
            text: finished.text,
            headers: finished.headers,
            ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
            ...(mail.attachments?.length ? { attachments: mail.attachments.map(({ filename, content }) => ({ filename, content })) } : {}),
          },
          { apiKey: config.RESEND_API_KEY!, byPerson },
        );
        return { id: id || null };
      } catch (error) {
        const reason =
          error instanceof ResendError ? (error.providerMessage ?? error.message) : error instanceof Error ? error.message : String(error);
        throw new Error(`Resend: ${reason}`);
      }
    }
    case "smtp":
      await smtpSend(config.SMTP_URL!, finished);
      return { id: null };
    default:
      throw new Error("Email disabled: set RESEND_API_KEY or SMTP_URL");
  }
}
