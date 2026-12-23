import { verifyPassword } from "@codefox/shared/auth/password.ts";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { eq, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import type { Db } from "@/lib/db/client";
import { resultsShareDays, resultsShares } from "@/lib/db/schema";
import { linkTokens } from "@/lib/links/secrets";
import { tellManagers } from "@/lib/notifications/tell";
import { utcDay, visitorKeys } from "@/lib/pages/visits";
import { shareByToken, shareFingerprint, type ShareRow } from "./shares";

/**
 * The public side of a shared link. Nothing about a viewer is kept: a view is a bare count a day, and the address
 * only feeds the in-memory limits.
 */

export const SHARE_PUBLIC = {
  perMinute: { max: 60, windowMs: 60_000 },
  perDay: 5_000,
  password: { minute: { max: 5, windowMs: 60_000 }, hour: { max: 20, windowMs: 3_600_000 }, day: 100 },
  cookieHours: 12,
} as const;

export type Opened = { kind: "live"; share: ShareRow } | { kind: "ended" } | { kind: "unknown" };

/** What a token opens: a live link (released as it stands, not past its end), an ended or revoked one, or nothing (a waiting link too). */
export async function openShare(db: Db, token: string, now = new Date()): Promise<Opened> {
  const row = await shareByToken(db, token);
  if (!row) return { kind: "unknown" };
  if (row.state === "revoked" || row.state === "ended" || (row.endsAt && row.endsAt <= now)) return { kind: "ended" };
  // Live, and as a person released it: the row's own shape (a tool's waiting change sits beside it, unread here).
  if (row.state !== "live" || row.releasedFingerprint !== shareFingerprint(row)) return { kind: "unknown" };
  return { kind: "live", share: row };
}

/** 60 a minute, an IPv6 address by its /64. */
export const shareMayView = (ip: string | null): boolean => rateLimitInfo("growth-share-view", visitorKeys(ip)[0]!.key, SHARE_PUBLIC.perMinute).ok;

/** Count one view of a live share; false when it is past 5,000 today (the managers told once). */
export async function countShareView(db: Db, share: ShareRow, now = new Date()): Promise<boolean> {
  const day = utcDay(now);
  const [row] = await db
    .insert(resultsShareDays)
    .values({ shareId: share.id, day, views: 1 })
    .onConflictDoUpdate({ target: [resultsShareDays.shareId, resultsShareDays.day], set: { views: sql`${resultsShareDays.views} + 1` } })
    .returning({ views: resultsShareDays.views });
  if (share.lastViewedOn !== day) await db.update(resultsShares).set({ lastViewedOn: day }).where(eq(resultsShares.id, share.id));
  const views = row?.views ?? 0;
  if (views === SHARE_PUBLIC.perDay + 1)
    await tellManagers(db, {
      topic: "trouble",
      tone: "warning",
      title: `The shared link ${share.name} is past its day's 5,000 views`,
      body: "It answers that it is busy until midnight UTC. Revoke it if it was shared further than you meant.",
      href: "/results/reports#links",
      groupKey: `results_share_busy:${share.id}:${day}`,
    });
  return views <= SHARE_PUBLIC.perDay;
}

// The cookie a right password gives: an HMAC of the share, when its password was set and the day, good for 12 hours
// (`<day>.<ends>.<signature>`). A new password changes `password_set_at`, so every cookie of the old one stops opening.
const cookies = () => linkTokens("growth.results_share.password");
export const shareCookieName = (share: Pick<ShareRow, "id">) => `gsh_${share.id}`;
export function shareCookieValue(share: Pick<ShareRow, "id" | "passwordSetAt">, now = new Date()): string {
  const day = utcDay(now);
  const ends = now.getTime() + SHARE_PUBLIC.cookieHours * 3_600_000;
  return `${day}.${ends}.${cookies().mint([share.id, share.passwordSetAt?.toISOString() ?? "", day], { expiresMs: ends })}`;
}
/** Whether a cookie opens a password share: its own share, its password as set now, not past its 12 hours. */
export function shareCookieOpens(share: Pick<ShareRow, "id" | "passwordSetAt">, value: string | undefined, now = new Date()): boolean {
  if (!value || !share.passwordSetAt) return false;
  const [day, ends, sig] = value.split(".");
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  return cookies().verifyExpiring([share.id, share.passwordSetAt.toISOString(), day], ends, sig, now.getTime());
}
/** The cookie's header: only for `/share/`, never read by a script, sent on a link from another site. */
export const shareCookieHeader = (share: Pick<ShareRow, "id" | "passwordSetAt">, now = new Date()): string =>
  `${shareCookieName(share)}=${shareCookieValue(share, now)}; Path=/share/; Max-Age=${SHARE_PUBLIC.cookieHours * 3600}; HttpOnly; Secure; SameSite=Lax`;

export type ShareCheck = "right" | "wrong" | "too_many" | "closed";
let running = 0;

/** Check a viewer's password: the address's limits first, the share's day after, then the password, which is forgotten. */
export async function checkSharePassword(db: Db, share: ShareRow, password: string, ip: string | null, now = new Date()): Promise<ShareCheck> {
  const key = visitorKeys(ip)[0]!.key;
  const minute = rateLimitInfo("growth-share-password-minute", key, SHARE_PUBLIC.password.minute).ok;
  const hour = rateLimitInfo("growth-share-password-hour", key, SHARE_PUBLIC.password.hour).ok;
  if (!minute || !hour) return "too_many";
  const day = utcDay(now);
  if (share.passwordMissesOn === day && share.passwordMisses >= SHARE_PUBLIC.password.day) return "closed";
  if (!share.passwordHash || running >= 4) return "too_many";
  running++;
  let right: boolean;
  try {
    right = await verifyPassword(share.passwordHash, password);
  } finally {
    running--;
  }
  if (right) return "right";
  await db.transaction(async (tx) => {
    const [after] = await tx
      .update(resultsShares)
      .set({ passwordMisses: sql`CASE WHEN ${resultsShares.passwordMissesOn} = ${day} THEN ${resultsShares.passwordMisses} + 1 ELSE 1 END`, passwordMissesOn: day })
      .where(eq(resultsShares.id, share.id))
      .returning({ misses: resultsShares.passwordMisses });
    if (after?.misses !== SHARE_PUBLIC.password.day) return;
    await writeAudit(tx, { actor: { type: "system" }, action: "share.password_closed", targetType: "results_share", targetId: share.id, meta: { day } });
    await tellManagers(tx, {
      topic: "trouble",
      tone: "danger",
      title: `Someone has tried many wrong passwords on the shared link ${share.name}`,
      body: "Its password form is closed until midnight UTC. Give it a new password to open the form again now.",
      href: "/results/reports#links",
      groupKey: `results_share_password:${share.id}:${day}`,
    });
  });
  return "wrong";
}
