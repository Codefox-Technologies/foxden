import { assertPasswordPolicy, hashPassword, verifyPassword } from "@codefox/shared/auth/password.ts";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { eq, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { Db, DbOrTx } from "@/lib/db/client";
import { shortLinks } from "@/lib/db/schema";
import { tellManagers } from "@/lib/notifications/tell";
import { visitorHost } from "./visitor-host";
import { utcDay, visitorKeys } from "./visits";
import { LINK_REFUSE } from "./words";

/**
 * A word for people outside, never a way for the company's own team to sign in; it does not hide the page it leads
 * to. Kept as an argon2id hash, never shown again, never in a tool's answer, a log line or the activity log. No
 * cookie: a person types it again on the next visit. The limits are checked before the password is; 100 wrong tries a
 * day for the link close the form until midnight UTC, a right password included.
 */

export const PASSWORD_LIMITS = {
  minute: { max: 5, windowMs: 60_000 },
  hour: { max: 20, windowMs: 3_600_000 },
  day: 100,
  atOnce: 4,
  /** The form's body, in bytes. */
  body: 1024,
} as const;

export async function passwordColumns(raw: unknown, link: { code: string; name: string }, by: { id: string }, now: Date): Promise<Refused | Pick<typeof shortLinks.$inferInsert, "passwordHash" | "passwordSetAt" | "passwordSetBy" | "passwordMisses" | "passwordMissesOn">> {
  const pw = typeof raw === "string" ? raw : "";
  try {
    assertPasswordPolicy(pw);
  } catch {
    return { error: LINK_REFUSE.passwordRule };
  }
  const plain = pw.trim().toLowerCase();
  if (plain === link.code.toLowerCase() || plain === link.name.trim().toLowerCase()) return { error: LINK_REFUSE.passwordName };
  return { passwordHash: await hashPassword(pw), passwordSetAt: now, passwordSetBy: by.id, passwordMisses: 0, passwordMissesOn: null };
}

export const noPassword = { passwordHash: null, passwordSetAt: null, passwordSetBy: null, passwordMisses: 0, passwordMissesOn: null } as const;

export const lockedToday = (link: { passwordMisses: number; passwordMissesOn: string | null }, now: Date): boolean =>
  link.passwordMissesOn === utcDay(now) && link.passwordMisses >= PASSWORD_LIMITS.day;

export type PasswordCheck = "right" | "wrong" | "closed" | "too_many" | "refused";

export function sameOrigin(req: Request): boolean {
  const host = (visitorHost(req) ?? new URL(req.url).host).toLowerCase();
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return req.headers.get("sec-fetch-site") === "same-origin";
}

let running = 0;

/** The limits first, then the password, which is then forgotten. */
export async function checkLinkPassword(db: Db, input: { linkId: string; password: string; req: Request; ip: string | null; now?: Date }): Promise<PasswordCheck> {
  if (!sameOrigin(input.req)) return "refused";
  const key = visitorKeys(input.ip)[0]!.key;
  const minute = rateLimitInfo("growth-link-password-minute", key, PASSWORD_LIMITS.minute).ok;
  const hour = rateLimitInfo("growth-link-password-hour", key, PASSWORD_LIMITS.hour).ok;
  if (!minute || !hour) return "too_many";
  const now = input.now ?? new Date();
  const [row] = await db
    .select({ id: shortLinks.id, name: shortLinks.name, hash: shortLinks.passwordHash, misses: shortLinks.passwordMisses, missesOn: shortLinks.passwordMissesOn })
    .from(shortLinks)
    .where(eq(shortLinks.id, input.linkId))
    .limit(1);
  if (!row?.hash) return "refused";
  if (lockedToday({ passwordMisses: row.misses, passwordMissesOn: row.missesOn }, now)) return "closed";
  if (running >= PASSWORD_LIMITS.atOnce) return "too_many";
  running++;
  let right: boolean;
  try {
    right = await verifyPassword(row.hash, input.password);
  } finally {
    running--;
  }
  if (right) return "right";
  await missed(db, row, now);
  return "wrong";
}

async function missed(db: Db, link: { id: string; name: string }, now: Date): Promise<void> {
  const day = utcDay(now);
  await db.transaction(async (tx) => {
    const [after] = await tx
      .update(shortLinks)
      .set({
        passwordMisses: sql`CASE WHEN ${shortLinks.passwordMissesOn} = ${day} THEN ${shortLinks.passwordMisses} + 1 ELSE 1 END`,
        passwordMissesOn: day,
      })
      .where(eq(shortLinks.id, link.id))
      .returning({ misses: shortLinks.passwordMisses });
    if (after?.misses !== PASSWORD_LIMITS.day) return;
    await closedToday(tx, link, day);
  });
}

async function closedToday(tx: DbOrTx, link: { id: string; name: string }, day: string): Promise<void> {
  await writeAudit(tx, { actor: { type: "system" }, action: "short_link.password_closed", targetType: "short_link", targetId: link.id, meta: { day } });
  await tellManagers(tx, {
    topic: "trouble",
    tone: "danger",
    title: `Someone has tried many wrong passwords on the short link ${link.name}`,
    body: "Its password form is closed until midnight UTC. Replace the password to open the form again now.",
    href: `/links/${link.id}`,
    groupKey: `short_link_password:${link.id}:${day}`,
  });
}

/**
 * Read to at most `max` bytes and no further, whatever its content-length said. Null when it is too long or not a
 * form post.
 */
export async function readPasswordForm(req: Request, max: number = PASSWORD_LIMITS.body): Promise<URLSearchParams | null> {
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return null;
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return new URLSearchParams();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}
