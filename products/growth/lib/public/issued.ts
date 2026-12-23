import { createHash } from "node:crypto";
import { linkTokens } from "@/lib/links/secrets";

/**
 * The one way a public page shows that a person pressed its button: a stamp issued when the page is drawn, signed
 * over its purpose, the link's token, the time and the words shown, and carried back by the post.
 * - A reader page's answer, agreement or withdrawal refuses a post without a good stamp, one sooner than a person
 * could act (`ACT_MS`), one past two days, or one whose words changed since. With the field a person must set, a mail
 * scanner that submits every form records nothing.
 * - A sign-up's confirmation and a reader's Subscribe again refuse the same way, so a scanner confirms no sign-up a
 * stranger made and undoes no unsubscribe.
 * - A sign-up reads only when its page was drawn: a missing or too fast stamp is a signal, never a refusal
 * (`lib/forms/guards.ts`).
 * The stamp is `<ms>.<digest of the words shown>.<signature>`, a wire format: never change the namespace or the
 * parts' order.
 */

const pages = linkTokens("growth-page-issued");

/** Sooner than this after the page was opened, a post is not a person's. */
export const ACT_MS = 3_000;
/** A page left open longer than this sends nothing: open it again. */
export const OPEN_MS = 2 * 86_400_000;

export type Purpose = "answer" | "agree" | "withdraw" | "signup" | "confirm" | "resubscribe";
export type IssuedReading = "ok" | "early" | "stale" | "changed" | "bad";

/** As the token carries them. */
export const digestOf = (words: string): string => createHash("sha256").update(words, "utf8").digest("base64url").slice(0, 22);

export function issue(link: string, purpose: Purpose, words = "", now: number = Date.now()): string {
  const at = String(now);
  const digest = digestOf(words);
  return `${at}.${digest}.${pages.mint([purpose, link, at, digest])}`;
}

/** Null for a stamp this server did not sign. */
export function issuedAt(raw: unknown, link: string, purpose: Purpose): number | null {
  if (typeof raw !== "string" || raw.length > 200) return null;
  const parts = raw.split(".");
  if (parts.length !== 3) return null;
  const [at, digest, signature] = parts as [string, string, string];
  if (!/^\d{12,15}$/.test(at) || !/^[A-Za-z0-9_-]{22}$/.test(digest)) return null;
  return pages.verify([purpose, link, at, digest], signature) ? Number(at) : null;
}

/**
 * What a posted `issued` says: `ok`; `early` (sooner than a person could act); `stale` (opened too long ago);
 * `changed` (the words it showed are not the words now); `bad` (missing, or not signed for this link and purpose).
 */
export function readIssued(raw: unknown, link: string, purpose: Purpose, words = "", now: number = Date.now()): IssuedReading {
  const at = issuedAt(raw, link, purpose);
  if (at === null) return "bad";
  const age = now - at;
  if (age < ACT_MS) return "early";
  if (age > OPEN_MS) return "stale";
  if ((raw as string).split(".")[1] !== digestOf(words)) return "changed";
  return "ok";
}
