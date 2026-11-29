import { randomBytes } from "node:crypto";
import { getDb } from "@/lib/db";
import { PLAYGROUND_PUBLIC_LINK_REFUSAL, PUBLIC_LINKS_OFF_REFUSAL, PlaygroundClosedError, playgroundOn, publicLinksOff } from "@/lib/playground";

/**
 * Meeting link sharing — the write/read sides of "anyone with the link can
 * view" (Corsac 0019 parity), backed by the `meeting_share_links` table.
 *
 * The token is a plaintext bearer capability (like Corsac's link_token): the
 * URL must stay re-showable in the manage panel and holding it IS the
 * entitlement, so it is NOT hashed the way one-time account invites are. One
 * live link per meeting (PK on meeting_id): create rotates, revoke deletes.
 *
 * Liveness (the expiry test) is NOT decided here — it lives in `isLinkLive`
 * from `@codefox/shared/access`, the same rule Corsac and the shared predicate
 * use. These functions only find/write the row.
 */

export interface MeetingLink {
  token: string;
  /** Epoch ms, or null for "never expires". */
  expiresAt: number | null;
}

/**
 * A link expiry from a caller: a future ISO instant, or null/undefined for
 * "never". Returns the ISO string to store, null, or the refusal.
 */
export function parseLinkExpiry(raw: unknown): string | null | { error: string } {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return { error: "expiresAt must be an ISO date or null" };
  const at = Date.parse(raw);
  if (Number.isNaN(at)) return { error: "expiresAt must be a valid ISO date" };
  if (at <= Date.now()) return { error: "The expiry must be in the future" };
  return new Date(at).toISOString();
}

function toLink(row: { token: string; expires_at: string | null }): MeetingLink {
  return { token: row.token, expiresAt: row.expires_at ? Date.parse(row.expires_at) : null };
}

/** Mint (or rotate) a meeting's live link. `expiresAt` is a text ISO or null. */
export async function createMeetingLink(
  meetingId: string,
  createdBy: string,
  expiresAt: string | null,
): Promise<MeetingLink | null> {
  // No public links on the playground (lib/playground.ts), from any surface.
  if (playgroundOn()) throw new PlaygroundClosedError(PLAYGROUND_PUBLIC_LINK_REFUSAL);
  // ARCTIC_PUBLIC_LINKS=off: no new links or rotations; links already minted keep resolving.
  if (publicLinksOff()) throw new PlaygroundClosedError(PUBLIC_LINKS_OFF_REFUSAL);
  const db = getDb();
  if (!db) return null;
  const token = randomBytes(32).toString("base64url");
  await db`
    insert into meeting_share_links (meeting_id, token, expires_at, created_by)
      values (${meetingId}, ${token}, ${expiresAt}, ${createdBy})
    on conflict (meeting_id) do update
      set token = excluded.token, expires_at = excluded.expires_at, created_by = excluded.created_by`;
  return { token, expiresAt: expiresAt ? Date.parse(expiresAt) : null };
}

/** Change (or clear) the expiry, keeping the same URL. No-op if there is no link. */
export async function setMeetingLinkExpiry(meetingId: string, expiresAt: string | null): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`update meeting_share_links set expires_at = ${expiresAt} where meeting_id = ${meetingId}`;
}

/** Revoke the link — the URL 404s from now on. Idempotent. */
export async function revokeMeetingLink(meetingId: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`delete from meeting_share_links where meeting_id = ${meetingId}`;
}

/** The meeting's current link, or null — for the manage panel. */
export async function getMeetingLink(meetingId: string): Promise<MeetingLink | null> {
  if (playgroundOn()) return null;
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ token: string; expires_at: string | null }[]>`
    select token, expires_at from meeting_share_links where meeting_id = ${meetingId}`;
  return row ? toLink(row) : null;
}

/** Resolve a public link token to its meeting id + link. A miss is a 404 by
 *  definition; liveness (expiry) is the caller's second step via isLinkLive. */
export async function resolveMeetingLink(
  token: string,
): Promise<{ meetingId: string; link: MeetingLink } | null> {
  // A link minted before the mode was on resolves to nothing: the URL 404s (lib/playground.ts).
  if (playgroundOn()) return null;
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ meeting_id: string; token: string; expires_at: string | null }[]>`
    select meeting_id, token, expires_at from meeting_share_links where token = ${token}`;
  return row ? { meetingId: row.meeting_id, link: toLink(row) } : null;
}
