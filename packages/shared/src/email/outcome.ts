/**
 * Whether a mail went out, said once for the suite. A server with no mail service (a fresh install's
 * `EMAIL_BACKEND=none`, or no key at all) sends nothing, and the `none` backend answers `suppressed`, not an
 * error. A caller that read that as success told people "Invite sent" and "Check your inbox" for mail that never
 * left. So:
 *
 * - `mailConfigured(env)` is the one test, asked BEFORE a screen promises a send.
 * - `mailOutcome(result)` reads a `SendResult` honestly: `suppressed` is `{ sent: false, reason: "no_transport" }`.
 * - `MAIL_OFF_COPY` is the one sentence every product shows (beside a copyable link where one exists).
 *
 * No import beyond the env predicates, so a client component can take the copy and the type.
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
 * True when a message handed to the transport reaches someone: a real backend (smtp or resend, explicit or
 * inferred from the key that is set), or a test mailbox the product says someone reads (`captured`, such as
 * Pampas' EMAIL_FILE_DIR). An explicit `EMAIL_BACKEND=none` stays off whatever keys are present.
 */
export function mailConfigured(env: MailEnv, opts: { captured?: boolean } = {}): boolean {
  if (opts.captured) return true;
  const backend = inferEmailBackend({ EMAIL_BACKEND: env.EMAIL_BACKEND, RESEND_API_KEY: env.RESEND_API_KEY, SMTP_URL: env.SMTP_URL });
  // The same reading as the Setup page's Email row (contracts/config-state.ts): a backend named without its key
  // is misconfigured there, and sends nothing here.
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
