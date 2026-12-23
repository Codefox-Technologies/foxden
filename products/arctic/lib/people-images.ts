import "server-only";
import { createHash } from "node:crypto";
import { getDb } from "./db";
import { personProfile } from "./people-profile";

/**
 * Scoped to the org, so photos never cross tenants. In order: Admin's profile photo (never stored here),
 * `users.image`, `people_images` (nothing writes it any more; a Microsoft photo there is a `data:` URL the
 * proxy serves as bytes), Gravatar while ARCTIC_GRAVATAR=on, then null for initials.
 */

export type ImageSource = "admin" | "users" | "google_directory" | "google_contact" | "microsoft_directory" | "gravatar";

/**
 * The only hosts the proxy may redirect to: otherwise a stored address could track every teammate who views an
 * avatar.
 */
const IMAGE_HOST_ALLOWLIST_SUFFIXES = [
  ".googleusercontent.com",
  ".gstatic.com",
  "gravatar.com",
] as const;

export function isSafeImageUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return IMAGE_HOST_ALLOWLIST_SUFFIXES.some((suffix) =>
    suffix.startsWith(".") ? host.endsWith(suffix) : host === suffix
  );
}

/** Never SVG: it can carry script, and these bytes are served from this app's own origin. */
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
/** A 96px directory photo is a few kilobytes. */
const MAX_PHOTO_BYTES = 200_000;

/** From the bytes, never a header; null when unknown. */
function sniffPhotoType(b: Uint8Array): (typeof PHOTO_TYPES)[number] | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

const DATA_URL_RE = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

/** Checked again on the way out: a row written by hand must not turn the proxy into something else. */
export function storedPhoto(url: string): { type: string; bytes: Buffer } | null {
  const m = DATA_URL_RE.exec(url);
  if (!m) return null;
  const bytes = Buffer.from(m[2]!, "base64");
  if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES || sniffPhotoType(bytes) !== m[1]) return null;
  return { type: m[1]!, bytes };
}

/** An allowlisted address, or (Microsoft only) a stored photo. */
function isStorableImage(imageUrl: string, source: ImageSource): boolean {
  return source === "microsoft_directory" ? storedPhoto(imageUrl) !== null : isSafeImageUrl(imageUrl);
}

/** Off by default: each probe sends a hash of a person's email address to a third party. */
function gravatarEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ARCTIC_GRAVATAR?.trim().toLowerCase() === "on";
}

/** Gravatar's key is the MD5 of the normalized email. */
export function gravatarUrl(email: string): string {
  const hash = createHash("md5").update(email.trim().toLowerCase()).digest("hex");
  // d=404: no stock placeholder for an unknown email, so we can fall through to initials.
  return `https://gravatar.com/avatar/${hash}?d=404&s=96`;
}

/** HEAD, 2s timeout. */
async function gravatarExists(email: string): Promise<boolean> {
  const url = gravatarUrl(email);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const resp = await fetch(url, { method: "HEAD", signal: controller.signal });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveImageForEmail(
  orgId: string,
  email: string
): Promise<{ url: string; source: ImageSource } | null> {
  const e = email.trim().toLowerCase();
  if (!e || !e.includes("@")) return null;

  const db = getDb();
  if (db) {
    // 1) and 2), filtered by org so photos never leak across tenants.
    const [userRow] = await db<{ image: string | null }[]>`
      select image from users
       where org_id = ${orgId} and lower(email) = ${e}
       order by (image is not null and image <> '') desc
       limit 1`;
    // The shared contract lets only Admin's own address through, so this needs no allowlist.
    const photo = userRow ? (await personProfile(e))?.photoUrl : null;
    if (photo) return { url: photo, source: "admin" };
    // users.image comes from sign-in providers we do not own, so it is checked too before redirecting to it.
    if (userRow?.image && isSafeImageUrl(userRow.image)) {
      return { url: userRow.image, source: "users" };
    }

    // 3) people_images, checked again on the way out.
    const [cacheRow] = await db<{ image_url: string; source: ImageSource }[]>`
      select image_url, source from people_images
       where org_id = ${orgId} and email = ${e}
       limit 1`;
    if (cacheRow && isStorableImage(cacheRow.image_url, cacheRow.source)) {
      return { url: cacheRow.image_url, source: cacheRow.source };
    }
  }

  if (gravatarEnabled() && (await gravatarExists(e))) {
    const url = gravatarUrl(e);
    if (isSafeImageUrl(url)) return { url, source: "gravatar" };
  }

  // 5) Nothing.
  return null;
}
