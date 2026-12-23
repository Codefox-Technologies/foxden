import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { resultsReportRecipients, resultsReports, users } from "@/lib/db/schema";
import { visitorKeys } from "@/lib/pages/visits";
import { maskAddress, stopDigestOf } from "./reports";
import { pauseIfNobody } from "./send";

/**
 * A Results mail's stop link, each recipient's own. Opening it changes nothing (a mail scanner opens links too); its
 * Stop button and a mail app's one-click post stop the mails at once, never held. An outside address is cleared and
 * only its digest kept, so a tool can never add it again. It is not a member's activity.
 */

export const STOP_LIMITS = { perMinute: { max: 30, windowMs: 60_000 }, body: 1024 } as const;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface StopView {
  recipientId: string;
  reportId: string;
  mail: string;
  who: string;
  stopped: boolean;
}

/** Null for a cut or a forged link. */
export async function readStop(db: Db, token: string): Promise<StopView | null> {
  if (!TOKEN.test(token)) return null;
  const [row] = await db
    .select({ r: resultsReportRecipients, mail: resultsReports.name, name: users.name })
    .from(resultsReportRecipients)
    .innerJoin(resultsReports, eq(resultsReports.id, resultsReportRecipients.reportId))
    .leftJoin(users, eq(users.id, resultsReportRecipients.userId))
    .where(eq(resultsReportRecipients.stopDigest, stopDigestOf(token)))
    .limit(1);
  if (!row) return null;
  return { recipientId: row.r.id, reportId: row.r.reportId, mail: row.mail, who: row.r.kind === "member" ? (row.name ?? "you") : maskAddress(row.r.address), stopped: row.r.removedAt !== null };
}

/** Whether an address may ask again this minute (30, an IPv6 address by its /64). */
export const stopMayAsk = (ip: string | null): boolean => rateLimitInfo("growth-results-stop", visitorKeys(ip)[0]!.key, STOP_LIMITS.perMinute).ok;

/** A stop post's form, read to at most 1 KB: url-encoded or multipart (RFC 8058 allows both). Null when it is longer. */
export async function readStopForm(req: Request): Promise<{ get(name: string): unknown } | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > STOP_LIMITS.body) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > STOP_LIMITS.body) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  }
  const bytes = Buffer.concat(chunks);
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (type.startsWith("multipart/form-data")) {
    try {
      return await new Response(bytes, { headers: { "content-type": req.headers.get("content-type")! } }).formData();
    } catch {
      return new URLSearchParams();
    }
  }
  return new URLSearchParams(bytes.toString("utf8"));
}

export async function stopByToken(db: Db, token: string, now = new Date()): Promise<"stopped" | "already" | "unknown"> {
  const view = await readStop(db, token);
  if (!view) return "unknown";
  if (view.stopped) return "already";
  const done = await db
    .update(resultsReportRecipients)
    .set({ removedAt: now, removedHow: "unsubscribe", pending: false, address: null })
    .where(and(eq(resultsReportRecipients.id, view.recipientId), isNull(resultsReportRecipients.removedAt)))
    .returning({ id: resultsReportRecipients.id });
  if (!done.length) return "already";
  await pauseIfNobody(db, view.reportId, now);
  return "stopped";
}
