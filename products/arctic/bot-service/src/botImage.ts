/**
 * Checked again here although the app checked it: this service takes an HTTP body, and the bytes are drawn
 * into a customer's call. No imports, because the worker, the server and the tests all read it.
 */

/** Formats a canvas can draw. No SVG: it is a script-bearing document. */
const BOT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** On decoded bytes. Matches ORG_BOT_IMAGE_MAX_BYTES in the app. */
export const BOT_IMAGE_MAX_BYTES = 512 * 1024;

const DATA_URL = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i;

/** A usable data: URL, or null. Null is not an error: the bot joins with the install's shipped tile. */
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
