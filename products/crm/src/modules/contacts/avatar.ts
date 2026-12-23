import { createHash } from "node:crypto";

/** A SHA-256 hash of the email, trimmed and lowercased. Null for a non-address. */
export function gravatarUrl(email: string | null | undefined, size = 128): string | null {
  const normalized = email?.trim().toLowerCase();
  if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return null;
  const hash = createHash("sha256").update(normalized).digest("hex");
  // d=404: no generic provider image, so a miss falls back to Fennec's initials.
  return `https://0.gravatar.com/avatar/${hash}?s=${size}&d=404&r=g`;
}

/**
 * A saved photo wins, then a Gravatar link only where the instance allows it (gravatar_photos), for team
 * members, whose photos are never stored. A contact's is looked up once and saved, so contact call sites
 * leave `gravatar` off.
 */
export function personAvatar(photo: string | null | undefined, email: string | null | undefined, gravatar = false): string | null {
  if (photo?.trim()) return photo.trim();
  return gravatar ? gravatarUrl(email) : null;
}
