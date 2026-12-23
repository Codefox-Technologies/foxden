import { formatSender } from "@codefox/shared/email/envelope";
import { ResendError, sendResendEmail } from "@codefox/shared/email/resend";

// Outbound email through Resend, the provider the rest of the fleet sends with. Off unless both the key and the
// sender are set: with either missing the worker sends nothing and the visitor chat never offers email updates, so a
// clean install promises nothing it cannot deliver.
export type EmailMessage = { to: string; subject: string; html: string; text: string; headers?: Record<string, string>; replyTo?: string; attachments?: { filename: string; content: Uint8Array }[] };

function emailKeys(env: Record<string, string | undefined> = process.env): { apiKey: string; from: string } | null {
  const apiKey = env.COMMUNICATIONS_RESEND_API_KEY?.trim();
  const from = env.COMMUNICATIONS_EMAIL_FROM?.trim();
  return apiKey && from ? { apiKey, from } : null;
}

export function emailAvailable(env: Record<string, string | undefined> = process.env): boolean {
  return emailKeys(env) !== null;
}

// A bare sender address takes the inbox's display name, so the visitor sees "Ask Acme University" in their mail list rather
// than a no-reply address; a configured "Name <address>" is used as written. The name is made safe by the suite's
// `formatSender`: nothing a person typed can close it early or start a header.
function senderFor(from: string, displayName: string): string {
  return from.includes("<") ? from : formatSender(displayName, from);
}

/** Refused as it is (a bad address, a mail too large): no retry mends that. A key, a limit or an outage may be mended. */
export function mailRefused(code: string): boolean {
  return /^email_rejected_4(00|04|13|22)$/.test(code);
}

export async function sendEmail(
  message: EmailMessage,
  displayName: string,
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch,
  /** `byPerson`: somebody wrote this mail, so it does not say a machine did. `idempotencyKey`: sent once however often it is tried. */
  options: { idempotencyKey?: string; byPerson?: boolean } = {},
): Promise<{ id: string }> {
  const keys = emailKeys(env);
  if (!keys) throw new Error("email_unconfigured");
  try {
    return await sendResendEmail(
      { from: senderFor(keys.from, displayName), to: [message.to], subject: message.subject, html: message.html, text: message.text, headers: message.headers, ...(message.replyTo ? { reply_to: message.replyTo } : {}), ...(message.attachments?.length ? { attachments: message.attachments } : {}) },
      { apiKey: keys.apiKey, fetcher, ...options },
    );
  } catch (error) {
    // The audit records the reason, so a refusal keeps its short code rather than the provider's text.
    // Two answers share this status: it took this mail already, or is still taking it.
    if (error instanceof ResendError && error.status === 409 && error.body.includes("concurrent")) throw new Error("email_still_sending");
    if (error instanceof ResendError && error.status !== undefined) throw new Error(`email_rejected_${error.status}`);
    throw error;
  }
}
