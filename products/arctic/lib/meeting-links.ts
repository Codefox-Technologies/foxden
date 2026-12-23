import { randomBytes } from "node:crypto";
import { getDb } from "@/lib/db";
import { PLAYGROUND_PUBLIC_LINK_REFUSAL, PUBLIC_LINKS_OFF_REFUSAL, PlaygroundClosedError, playgroundOn, publicLinksOff } from "@/lib/playground";

/**
 * The token is stored in the clear, not hashed: the owner must be able to see the URL again. One live link per
 * meeting: create rotates, revoke deletes. Whether it has expired is `isLinkLive`'s to say, not this file's.
 */

export interface MeetingLink {
  token: string;
  /** Epoch ms, null for never. */
  expiresAt: number | null;
  /** Also on the client door, for the people from outside who were invited. */
  forClients: boolean;
}

/** A future ISO instant, or null for never. An object is the refusal. */
export function parseLinkExpiry(raw: unknown): string | null | { error: string } {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return { error: "expiresAt must be an ISO date or null" };
  const at = Date.parse(raw);
  if (Number.isNaN(at)) return { error: "expiresAt must be a valid ISO date" };
  if (at <= Date.now()) return { error: "The expiry must be in the future" };
  return new Date(at).toISOString();
}

function toLink(row: { token: string; expires_at: string | null; for_clients: boolean }): MeetingLink {
  return { token: row.token, expiresAt: row.expires_at ? Date.parse(row.expires_at) : null, forClients: row.for_clients };
}

/** `expiresAt` is ISO text, or null. */
export async function createMeetingLink(
  meetingId: string,
  createdBy: string,
  expiresAt: string | null,
): Promise<MeetingLink | null> {
  // No public links on the playground, from any surface.
  if (playgroundOn()) throw new PlaygroundClosedError(PLAYGROUND_PUBLIC_LINK_REFUSAL);
  // ARCTIC_PUBLIC_LINKS=off: links already made keep working.
  if (publicLinksOff()) throw new PlaygroundClosedError(PUBLIC_LINKS_OFF_REFUSAL);
  const db = getDb();
  if (!db) return null;
  const token = randomBytes(32).toString("base64url");
  await db`
    insert into meeting_share_links (meeting_id, token, expires_at, created_by)
      values (${meetingId}, ${token}, ${expiresAt}, ${createdBy})
    on conflict (meeting_id) do update
      set token = excluded.token, expires_at = excluded.expires_at, created_by = excluded.created_by, for_clients = false`;
  return { token, expiresAt: expiresAt ? Date.parse(expiresAt) : null, forClients: false };
}

/** Keeps the URL. Does nothing when there is no link. */
export async function setMeetingLinkExpiry(meetingId: string, expiresAt: string | null): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`update meeting_share_links set expires_at = ${expiresAt} where meeting_id = ${meetingId}`;
}

export async function setMeetingLinkForClients(meetingId: string, on: boolean): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`update meeting_share_links set for_clients = ${on} where meeting_id = ${meetingId}`;
}

/** Idempotent; the URL answers 404 from now on. */
export async function revokeMeetingLink(meetingId: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`delete from meeting_share_links where meeting_id = ${meetingId}`;
}

export async function getMeetingLink(meetingId: string): Promise<MeetingLink | null> {
  if (playgroundOn()) return null;
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ token: string; expires_at: string | null; for_clients: boolean }[]>`
    select token, expires_at, for_clients from meeting_share_links where meeting_id = ${meetingId}`;
  return row ? toLink(row) : null;
}

/** The caller must still check the expiry with isLinkLive. */
export async function resolveMeetingLink(
  token: string,
): Promise<{ meetingId: string; link: MeetingLink } | null> {
  // A link made before the mode was on answers 404.
  if (playgroundOn()) return null;
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ meeting_id: string; token: string; expires_at: string | null; for_clients: boolean }[]>`
    select meeting_id, token, expires_at, for_clients from meeting_share_links where token = ${token}`;
  return row ? { meetingId: row.meeting_id, link: toLink(row) } : null;
}
