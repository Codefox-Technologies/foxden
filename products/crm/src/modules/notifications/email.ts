import { eq } from "drizzle-orm";
import { deriveToken, safeEqual } from "@/common/crypto";
import { env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { users } from "@/db/schema";
import { listBrands } from "@/modules/brands/service";
import { staffMail, subjectLine, unsubscribeHeaders } from "@/modules/messaging/layout";
import { sendAlertMail } from "@/modules/portal/mail";

/**
 * Mailed only to a person who chose "At once" for the topic. Sent from the instance's oldest brand, since
 * a notice has no deal or partner to name one. It carries a "Stop these emails" link and the one-click
 * List-Unsubscribe pair, which turn email off for that one topic.
 */

/**
 * `<userId>.<topic>.<mac>`: stops one person's email for one topic. Replayable and never expiring, as a
 * contact's unsubscribe is (`messaging/unsubscribe.ts`).
 */
function noticeUnsubscribeToken(userId: string, topic: string): string {
  return `${userId}.${topic}.${deriveToken(`${userId}.${topic}`, "notice-unsubscribe")}`;
}

/** Null when the token does not verify. */
export function verifyNoticeUnsubscribeToken(token: string): { userId: string; topic: string } | null {
  const [userId, topic, mac, ...rest] = token.split(".");
  if (!userId || !topic || !mac || rest.length > 0) return null;
  return safeEqual(deriveToken(`${userId}.${topic}`, "notice-unsubscribe"), mac) ? { userId, topic } : null;
}

export function noticeUnsubscribeUrl(userId: string, topic: string, origin: string = env().APP_ORIGIN): string {
  return `${origin.replace(/\/+$/, "")}/api/notifications/unsubscribe?t=${encodeURIComponent(noticeUnsubscribeToken(userId, topic))}`;
}

interface NoticeMail {
  title: string;
  body: string | null;
  /** A path inside Fennec, or null for a notice that opens nothing. */
  href: string | null;
}

/**
 * The title is a header: every control character goes, so a name cannot start a header of its own. A job
 * queued before topics rode along has no `stopUrl`.
 */
export function noticeEmailCopy(notice: NoticeMail, origin: string = env().APP_ORIGIN, stopUrl?: string): { subject: string; text: string; html: string } {
  const link = notice.href ? `${origin.replace(/\/+$/, "")}${notice.href}` : null;
  const mail = staffMail({
    title: notice.title,
    body: notice.body ? [notice.body] : [],
    ...(link ? { action: { url: link, label: "Open in Fennec" } } : {}),
    footer: [
      "You chose to get this by email. Change that from the bell in the sidebar, under Notification settings.",
      ...(stopUrl ? [{ lead: "Or stop emails like this one:", label: "Unsubscribe", url: stopUrl }] : []),
    ],
  });
  return { subject: subjectLine(notice.title), ...mail };
}

/**
 * Throws only when the provider refused the mail, so the outbox retries. No provider, no brand, or a
 * person who has left is not an outage: no retry would change it.
 */
export async function sendNoticeEmail(
  db: DbOrTx,
  payload: Record<string, unknown>,
): Promise<"sent" | "unavailable" | "no_brand" | "gone" | "invalid"> {
  const userId = String(payload.userId ?? "");
  const title = String(payload.title ?? "");
  if (!userId || !title) return "invalid";
  if (!features.email()) return "unavailable";
  const [person] = await db.select({ email: users.email, disabledAt: users.disabledAt, kind: users.kind }).from(users).where(eq(users.id, userId)).limit(1);
  if (!person || person.disabledAt || person.kind !== "person") return "gone";
  const [brand] = await listBrands(db);
  if (!brand) return "no_brand";
  const href = typeof payload.href === "string" && /^\/(?!\/)/.test(payload.href) ? payload.href : null;
  const stopUrl = typeof payload.topic === "string" && payload.topic ? noticeUnsubscribeUrl(userId, payload.topic) : undefined;
  const sent = await sendAlertMail(db, {
    brandId: brand.id,
    to: person.email,
    ...noticeEmailCopy({ title, body: typeof payload.body === "string" ? payload.body : null, href }, undefined, stopUrl),
    ...(stopUrl ? { headers: unsubscribeHeaders(stopUrl, { oneClick: true }) } : {}),
  });
  // `sendAlertMail` answers false rather than throwing; swallowed, the job would be done for a mail nobody
  // got.
  if (!sent) throw new Error(`notice email for ${userId} was not accepted`);
  return "sent";
}
