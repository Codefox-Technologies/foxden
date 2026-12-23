/**
 * With no mail service the backend answers `suppressed`, not an error, so never read that as sent. Ask
 * `mailConfigured(env)` BEFORE a screen promises a send, read the result with `mailOutcome`, and show
 * `MAIL_OFF_COPY`. A client component may import this.
 */

import { inferEmailBackend } from "../env/predicates.ts";

/** What a person reads when they asked for an email on a server with no mail service. */
export const MAIL_OFF_COPY = "No mail service is set up, so no email went out.";

/** The mail keys `mailConfigured` reads; a product passes its whole env. */
export interface MailEnv {
  EMAIL_BACKEND?: string;
  RESEND_API_KEY?: string;
  SMTP_URL?: string;
}

/**
 * True when a message handed to the transport reaches someone: a real backend, or a test mailbox the product says
 * someone reads (`captured`). An explicit `EMAIL_BACKEND=none` stays off whatever keys are present.
 */
export function mailConfigured(env: MailEnv, opts: { captured?: boolean } = {}): boolean {
  if (opts.captured) return true;
  const backend = inferEmailBackend({ EMAIL_BACKEND: env.EMAIL_BACKEND, RESEND_API_KEY: env.RESEND_API_KEY, SMTP_URL: env.SMTP_URL });
  // A backend named without its key sends nothing, as the Setup page's Email row says (contracts/config-state.ts).
  if (backend === "resend") return Boolean(env.RESEND_API_KEY?.trim());
  if (backend === "smtp") return Boolean(env.SMTP_URL?.trim());
  return false;
}

/** A send, read honestly. `no_transport`: no mail service, nothing left. */
export type MailOutcome =
  | { sent: true; outcome: "accepted" | "delivered_pending" | "captured"; relay?: string }
  | { sent: false; reason: "no_transport" };

/** Reads a transport's `SendResult`. A suppressed message went nowhere, unless a test mailbox captured it. */
export function mailOutcome(
  result: { outcome: "accepted" | "delivered_pending" | "suppressed"; relay?: string },
  opts: { captured?: boolean } = {},
): MailOutcome {
  if (result.outcome === "suppressed") return opts.captured ? { sent: true, outcome: "captured" } : { sent: false, reason: "no_transport" };
  return { sent: true, outcome: result.outcome, ...(result.relay ? { relay: result.relay } : {}) };
}
