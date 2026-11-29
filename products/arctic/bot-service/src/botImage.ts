/**
 * The tenant tile image a dispatch may carry.
 *
 * Multi-tenant installs (one meet.example.com, many customer orgs) let an org
 * admin upload the picture their notetaker shows on its camera tile — Settings
 * → Notetaker in the app, stored per org and sent inline on the dispatch
 * (`lib/org-brand.ts`, `lib/bot.ts`). This module is the bot side's own gate on
 * that value.
 *
 * Re-validated here rather than trusted, even though the app validated it on
 * the way in: this service takes an HTTP body, and the bytes end up drawn into
 * a canvas that is captureStream'd into a live customer meeting. A leaf module
 * with no imports, for the same reason brand.ts is one — the worker, the
 * server and the tests all read it.
 */

/** Formats a canvas can draw. No SVG: it is a script-bearing document. */
export const BOT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/**
 * Cap on DECODED image bytes. Matches ORG_BOT_IMAGE_MAX_BYTES in the app, and
 * exists independently of it: a dispatch reaching this service did not
 * necessarily come from that code path.
 */
export const BOT_IMAGE_MAX_BYTES = 512 * 1024;

const DATA_URL = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i;

/**
 * A usable data: URL, or null for anything else. Null is deliberately not an
 * error: an unusable image means this bot joins with the install's shipped
 * tile, which is the tile every bot had before tenant art existed. A meeting
 * is never worth failing over a picture.
 */
export function sanitizeBotImage(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const value = input.trim();
  if (!value) return null;
  const match = DATA_URL.exec(value);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  if (!(BOT_IMAGE_TYPES as readonly string[]).includes(mime)) return null;
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length === 0 || bytes.length > BOT_IMAGE_MAX_BYTES) return null;
  return `data:${mime};base64,${bytes.toString("base64")}`;
}
