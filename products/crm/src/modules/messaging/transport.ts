import { inferEmailBackend } from "@codefox/shared/env";
import { finishMail } from "@codefox/shared/email/envelope.ts";
import { ResendError, sendResendEmail } from "@codefox/shared/email/resend.ts";
import { env } from "@/config/env";
import { mailsOnlyVisitor, offOnPlayground } from "@/config/playground";
import { smtpSend, type SmtpMail } from "./smtp";

/**
 * The mail port (configuration plan, Later, INT-04): every mail Fennec sends
 * (the outbox's template mail, the portal's credential mails, the alerts)
 * leaves through `sendMail`, over whichever transport the box names. Resend
 * when `RESEND_API_KEY` is set, exactly as before; else SMTP when `SMTP_URL`
 * is; else nothing, and the callers stay closed (`features.email()` is false).
 * Who is mailed is not decided here.
 */
type OutgoingMail = SmtpMail;

interface MailConfig {
  RESEND_API_KEY?: string;
  SMTP_URL?: string;
}

const boxConfig = (): MailConfig => ({ RESEND_API_KEY: env().RESEND_API_KEY, SMTP_URL: env().SMTP_URL });

/**
 * Which transport the box names, Resend first; null is no outbound mail. The suite's one reading
 * (`inferEmailBackend`); Fennec has no `EMAIL_BACKEND` key, so the credential that is set decides.
 */
export function mailTransport(config: MailConfig = boxConfig()): "resend" | "smtp" | null {
  const backend = inferEmailBackend({ RESEND_API_KEY: config.RESEND_API_KEY, SMTP_URL: config.SMTP_URL });
  return backend === "none" ? null : backend;
}

/**
 * Send one mail. Resolves with the provider's id where it gives one (Resend's,
 * which its delivery webhook reports against) and throws when the transport
 * refuses it or none is set.
 */
export async function sendMail(mail: OutgoingMail, config: MailConfig = boxConfig()): Promise<{ id: string | null }> {
  // On the playground mail goes to the visitor's own address and nobody else's, whatever asked for it
  // (config/playground.ts): nothing here may mail a stranger from our domain.
  const e = env();
  if (e.PLAYGROUND_MODE === "on" && !mailsOnlyVisitor(e.PLAYGROUND_VISITOR_EMAIL ?? "", mail.to)) {
    throw new Error(offOnPlayground("Mail to anyone but you"));
  }
  // The suite's finish (`finishMail`): a subject on one line, a text part whatever the template had, and
  // the headers that say a machine sent it. The Resend driver applies it itself; SMTP gets it here.
  const { byPerson, ...finished } = finishMail(mail, { byPerson: mail.byPerson });
  switch (mailTransport(config)) {
    case "resend": {
      // The suite's Resend driver (`@codefox/shared/email/resend`): one `fetch`, a timeout, no SDK.
      try {
        const { id } = await sendResendEmail(
          {
            from: finished.from,
            to: finished.to,
            subject: finished.subject,
            html: finished.html,
            text: finished.text,
            headers: finished.headers,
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
