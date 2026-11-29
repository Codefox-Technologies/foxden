// The WhatsAppBackend port. The only code that talks to Meta sits behind it, so everything above — the outbox, the
// inbound worker, settings, the MCP tools — is backend-agnostic and testable against a fake.
//
// Deliberately the same shape as `lib/slack/backend.ts`'s `WebApiOutcome`: both wrap a vendor that answers most
// failures with a 200 and an error body, and both need the caller to know whether to retry, hold everything, or
// give up on this one message. Keeping the vocabulary identical means the two outboxes read the same.

/**
 * What a Cloud API call came to:
 * - `token`: the access token no longer works (expired, revoked, permissions removed); hold everything.
 * - `window`: Meta refused because the 24-hour customer-service window has closed. Not retryable, and not an
 *   error on this instance's part — the conversation has to wait for the customer to write again.
 * - `undeliverable`: this recipient cannot receive it (not a WhatsApp user, blocked, number invalid).
 * - `refused`: Meta will never accept this request as sent.
 * - `retry` / `rate_limited`: as for Slack. `ambiguous` is a timeout — Meta may have sent it.
 */
export type WhatsAppOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "rate_limited"; retryAfterMs: number }
  | { kind: "retry"; code: string }
  | { kind: "token"; code: string }
  | { kind: "window"; code: string }
  | { kind: "undeliverable"; code: string }
  | { kind: "refused"; code: string };

/** The connected sender, as Meta describes it: what an operator checks they have the right number. */
export type WhatsAppSender = { phoneNumberId: string; displayNumber: string | null; verifiedName: string | null };

export interface WhatsAppBackend {
  /** The sender behind a token and phone number id, for the connect screen. */
  sender(token: string, phoneNumberId: string): Promise<WhatsAppOutcome<WhatsAppSender>>;
  /** A plain-text message. Returns Meta's own id, which later delivery reports refer to. */
  sendText(token: string, input: { phoneNumberId: string; to: string; body: string }): Promise<WhatsAppOutcome<{ wamid: string }>>;
  /** Mark the customer's message read, so their client shows the ticks. Best-effort by design. */
  markRead(token: string, input: { phoneNumberId: string; wamid: string }): Promise<WhatsAppOutcome<true>>;
}
