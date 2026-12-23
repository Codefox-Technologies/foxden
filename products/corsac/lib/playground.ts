import { env, type Env } from "@/lib/config/env";
import { InvalidStateError } from "@/lib/documents/errors";
import { GUEST_EMAIL_DOMAIN, isGuestAddress } from "@/lib/guest-label";

/**
 * One shared install whose members are strangers to each other. The rules that make it safe:
 * 1. Each member sees only their own work: every document is `private`, widening, shares and view links are
 * off, and no list of people is drawn.
 * 2. Send to yourself only, checked when a recipient is added or changed and again at send. Invitations,
 * delegation, bulk send, direct links, webhooks and embedding are off, so nothing can mail a third party from
 * our domain.
 * 3. Documents are deleted after `PLAYGROUND_RETENTION_DAYS`, and AI calls, uploads and sends are capped per
 * person per UTC day.
 * 4. The sealed PDF is never served at the public verify address, so nobody can publish a file from our
 * domain; verification itself still works.
 */

export interface PlaygroundConfig {
  retentionDays: number;
  aiDailyLimit: number;
  uploadDailyLimit: number;
  sendDailyLimit: number;
}

/** Used when the operator set neither key, so a deploy that has never heard of them is capped all the same. */
export const PLAYGROUND_UPLOAD_DAILY_DEFAULT = 10;
export const PLAYGROUND_SEND_DAILY_DEFAULT = 10;

/** Null on every other install. The env schema guarantees the first two are set when it is on. */
export function playground(
  e: Pick<Env, "PLAYGROUND_MODE" | "PLAYGROUND_RETENTION_DAYS" | "PLAYGROUND_AI_DAILY_LIMIT"> &
    Partial<Pick<Env, "PLAYGROUND_UPLOAD_DAILY_LIMIT" | "PLAYGROUND_SEND_DAILY_LIMIT">> = env(),
): PlaygroundConfig | null {
  if (e.PLAYGROUND_MODE !== "on") return null;
  return {
    retentionDays: e.PLAYGROUND_RETENTION_DAYS!,
    aiDailyLimit: e.PLAYGROUND_AI_DAILY_LIMIT!,
    uploadDailyLimit: e.PLAYGROUND_UPLOAD_DAILY_LIMIT ?? PLAYGROUND_UPLOAD_DAILY_DEFAULT,
    sendDailyLimit: e.PLAYGROUND_SEND_DAILY_LIMIT ?? PLAYGROUND_SEND_DAILY_DEFAULT,
  };
}

export function playgroundOn(e?: Pick<Env, "PLAYGROUND_MODE">): boolean {
  return (e ?? env()).PLAYGROUND_MODE === "on";
}

/**
 * An `InvalidStateError`, so every surface that words a service refusal says this one too, with no new
 * mapping.
 */
export class PlaygroundRefusalError extends InvalidStateError {}

export function playgroundNotice(c: PlaygroundConfig): string {
  const days = c.retentionDays === 1 ? "1 day" : `${c.retentionDays} days`;
  return `Your own sandbox, filled with sample data. It clears after ${days}.`;
}

export const PLAYGROUND_SEND_NOTE = "You can only send documents to yourself.";

export const SEND_TO_SELF_REFUSAL =
  "On the playground you can only send documents to yourself: every recipient must use your own email address.";

const normal = (email: string): string => email.trim().toLowerCase();

/** Trimmed and case-insensitive. */
export function isOwnAddress(ownerEmail: string | null | undefined, email: string): boolean {
  return !!ownerEmail && normal(ownerEmail) === normal(email);
}

/** A guest has no mailbox: the address is under `.invalid` (RFC 2606), so it can never be delivered to. */
export { GUEST_EMAIL_DOMAIN, isGuestAddress };

/** Said where a setting stays on a screen the playground cannot make work. */
export const SWITCHED_OFF_ON_PLAYGROUND = "Switched off in the playground";

export const GUEST_NO_EMAIL_REFUSAL =
  "Guests have no email address, so nothing can be emailed here. Sign in with your Google or Microsoft account to use email, or sign the document yourself in the browser.";

/** Refuses a feature that sends an email when its owner is a guest. */
export function assertCanEmail(ownerEmail: string | null | undefined, what: string): void {
  if (isGuestAddress(ownerEmail)) throw new PlaygroundRefusalError(`${what}: ${GUEST_NO_EMAIL_REFUSAL}`);
}

/**
 * Playground only. A document with no owner has nobody it may be sent to. A guest may name only their own
 * placeholder address, and no mail goes to it (`email.send` drops it).
 */
export function assertSendToSelf(ownerEmail: string | null | undefined, email: string): void {
  if (!playgroundOn()) return;
  if (!isOwnAddress(ownerEmail, email)) throw new PlaygroundRefusalError(isGuestAddress(ownerEmail) ? GUEST_NO_EMAIL_REFUSAL : SEND_TO_SELF_REFUSAL);
}

export function offOnPlayground(what: string): string {
  return `${what} is turned off on the playground.`;
}

export function refuseOnPlayground(what: string): void {
  if (playgroundOn()) throw new PlaygroundRefusalError(offOnPlayground(what));
}

/** The owner downloads it signed in. */
export const PUBLIC_ARTIFACT_REFUSAL =
  `${offOnPlayground("Downloading the signed PDF from its verification link")} Download it from your document while you are signed in.`;
