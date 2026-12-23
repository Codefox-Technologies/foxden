/**
 * What a Cloud API call came to:
 * - `token`: the access token no longer works; hold everything.
 * - `window`: the 24-hour customer-service window has closed. Not retryable: the customer has to write again.
 * - `undeliverable`: this recipient cannot receive it.
 * - `refused`: Meta will never accept this request as sent.
 * - `retry` / `rate_limited`: as for Slack. `ambiguous` is a timeout: Meta may have sent it.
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
  sendTemplate(token: string, input: { phoneNumberId: string; to: string; name: string; language: string; variables: string[] }): Promise<WhatsAppOutcome<{ wamid: string }>>;
  /** The business account's approved templates, for an outreach product's picker. */
  templates(token: string, wabaId: string): Promise<WhatsAppOutcome<Array<{ name: string; language: string; category: string; status: string }>>>;
}
