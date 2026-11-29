import { env, type Env } from "@/lib/config/env";
import { InvalidStateError } from "@/lib/documents/errors";
import { GUEST_EMAIL_DOMAIN, isGuestAddress } from "@/lib/guest-label";

/**
 * The public playground (`PLAYGROUND_MODE=on`): one shared Corsac install
 * where anyone with a free Codefox Cloud account signs in with Codefox and
 * uses Corsac for themselves. Corsac is one organisation per install, so the
 * playground's members share it, and three rules make that safe:
 *
 *  1. **Each member sees only their own work.** Every document and template
 *     is `private` (the sharing ladder's own rung, which excludes admins too),
 *     widening is refused, shares and view links are off, and the people a
 *     dashboard would otherwise list are never drawn.
 *  2. **Send to yourself only.** Every recipient must carry the sending
 *     member's own address, checked where a recipient is added or changed and
 *     again at send, so nothing here can mail a third party from our domain:
 *     invitations, delegation, bulk send, direct links, view links, webhooks
 *     and embedding are all off.
 *  3. **Nothing is kept.** Documents are deleted, rows and bytes, after
 *     `PLAYGROUND_RETENTION_DAYS` (lib/sweeps/housekeeping.ts), and each person
 *     gets `PLAYGROUND_AI_DAILY_LIMIT` AI calls a UTC day (lib/ai/usage.ts),
 *     `PLAYGROUND_UPLOAD_DAILY_LIMIT` uploads and `PLAYGROUND_SEND_DAILY_LIMIT`
 *     sends (lib/playground-usage.ts).
 *  4. **Nothing is hosted for strangers.** The sealed PDF is never served at
 *     the public `/verify/<token>/artifact` address (a person downloads it from
 *     their own document, signed in), so a visitor cannot use our domain to
 *     publish an arbitrary file; verification itself still works.
 *
 * Unset, every function here answers "not the playground" and nothing about
 * any other install changes.
 */

export interface PlaygroundConfig {
  retentionDays: number;
  aiDailyLimit: number;
  /** PDFs one person may upload per UTC day (lib/playground-usage.ts). */
  uploadDailyLimit: number;
  /** Documents one person may send per UTC day (lib/playground-usage.ts). */
  sendDailyLimit: number;
}

/**
 * What the two daily caps are when `PLAYGROUND_MODE=on` and the operator set
 * neither key, so a deploy that has never heard of them is capped all the same.
 * Ten of each is plenty to try the product: upload, place fields, send, sign.
 */
export const PLAYGROUND_UPLOAD_DAILY_DEFAULT = 10;
export const PLAYGROUND_SEND_DAILY_DEFAULT = 10;

/** The playground's numbers, or null on every other install. The env schema guarantees the first two are set when it is on. */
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
 * A playground rule said no. An `InvalidStateError`, so every surface that
 * already turns a service refusal into words (the dashboard's inline errors,
 * /api/v1's 422 problem, an MCP tool's refusal text, the ceremony's 409)
 * says this one too, with no new mapping to forget.
 */
export class PlaygroundRefusalError extends InvalidStateError {}

/** The shell's note, its one friendly line: what this place is and how long anything here lasts. */
export function playgroundNotice(c: PlaygroundConfig): string {
  const days = c.retentionDays === 1 ? "1 day" : `${c.retentionDays} days`;
  return `Your own sandbox, filled with sample data. It clears after ${days}.`;
}

/** The note's second line: the one limit Corsac adds. */
export const PLAYGROUND_SEND_NOTE = "You can only send documents to yourself.";

export const SEND_TO_SELF_REFUSAL =
  "On the playground you can only send documents to yourself: every recipient must use your own email address.";

const normal = (email: string): string => email.trim().toLowerCase();

/** True when `email` is the sender's own address (trimmed, case-insensitive). */
export function isOwnAddress(ownerEmail: string | null | undefined, email: string): boolean {
  return !!ownerEmail && normal(ownerEmail) === normal(email);
}

/**
 * A playground guest (Cloud's "Try without an account") has no mailbox: Cloud files
 * them under an address at this domain, which is under `.invalid` (RFC 2606) so it can
 * never be delivered to. It only keeps people distinct, as every sign-in here keys
 * on an address.
 */
export { GUEST_EMAIL_DOMAIN, isGuestAddress };

/** Said where a setting stays on a screen the playground cannot make work. */
export const SWITCHED_OFF_ON_PLAYGROUND = "Switched off in the playground";

export const GUEST_NO_EMAIL_REFUSAL =
  "Guests have no email address, so nothing can be emailed here. Sign in with your Google or Microsoft account to use email, or sign the document yourself in the browser.";

/** Refuse a feature that sends an email when its owner is a guest. A no-op for everyone else. */
export function assertCanEmail(ownerEmail: string | null | undefined, what: string): void {
  if (isGuestAddress(ownerEmail)) throw new PlaygroundRefusalError(`${what}: ${GUEST_NO_EMAIL_REFUSAL}`);
}

/**
 * Refuse a recipient address that is not the sender's own, on the playground
 * only. A document with no owner has nobody it may be sent to. A guest's "own
 * address" is a placeholder, so a guest may name only that (to sign for
 * themselves); no mail goes to it (`email.send` drops it).
 */
export function assertSendToSelf(ownerEmail: string | null | undefined, email: string): void {
  if (!playgroundOn()) return;
  if (!isOwnAddress(ownerEmail, email)) throw new PlaygroundRefusalError(isGuestAddress(ownerEmail) ? GUEST_NO_EMAIL_REFUSAL : SEND_TO_SELF_REFUSAL);
}

/** The words for a feature the playground turns off. */
export function offOnPlayground(what: string): string {
  return `${what} is turned off on the playground.`;
}

/** Refuse a feature outright on the playground. */
export function refuseOnPlayground(what: string): void {
  if (playgroundOn()) throw new PlaygroundRefusalError(offOnPlayground(what));
}

/** The public sealed-PDF address says no on the playground. The owner's own download (signed in) is the way. */
export const PUBLIC_ARTIFACT_REFUSAL =
  `${offOnPlayground("Downloading the signed PDF from its verification link")} Download it from your document while you are signed in.`;
