import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { sql } from "drizzle-orm";
import { clientIp } from "@/lib/auth/request-guard";
import type { Db } from "@/lib/db/client";
import { memberBookingLink } from "@/lib/outbound/arctic";
import { readBookToken, withRef, type BookingSource } from "./links";
import { BOOKING_WORDS } from "./words";

/**
 * The public answer to a booking link (`/book/<token>`), with no session and no cookie: a `302` to the member's
 * booking page, asked of Arctic when the link is opened, so a page changed there is followed. Where it sends is
 * Arctic's answer and never the request's; a forged, changed or unknown link never redirects. Nothing is recorded
 * here: the booking itself is what counts. Arctic's answer for a member is kept in memory for a minute, so a
 * campaign's readers do not each ask it.
 */

export const BOOK_LIMIT = { max: 120, windowMs: 60_000 } as const;
const PLAIN = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "content-type": "text/plain; charset=utf-8" } as const;
const say = (words: string, status: number, more: Record<string, string> = {}) => new Response(words, { status, headers: { ...PLAIN, ...more } });

const KEEP_MS = 60_000;
const KEEP = 1_000;
const PAGES = new Map<string, { url: string | null; until: number }>();

export const forgetBookingPages = (): void => PAGES.clear();

/** Null when they have none, or "wait" when Arctic did not answer. */
export async function bookingPageOf(email: string, now = Date.now()): Promise<{ url: string | null } | "off" | "wait"> {
  const key = email.trim().toLowerCase();
  const kept = PAGES.get(key);
  if (kept && kept.until > now) return { url: kept.url };
  const asked = await memberBookingLink(key);
  if (!asked.ok) return asked.why === "off" ? "off" : "wait";
  if (PAGES.size >= KEEP) PAGES.delete(PAGES.keys().next().value!);
  PAGES.set(key, { url: asked.url, until: now + KEEP_MS });
  return { url: asked.url };
}

/** From the page's live version, or a running test's variant. */
async function memberEmail(db: Db, parts: NonNullable<ReturnType<typeof readBookToken>>): Promise<string | null> {
  const [row] = (await db.execute(
    parts.from === "email"
      ? sql`SELECT u.email FROM users u WHERE u.id = ${parts.memberId} AND u.kind = 'person' LIMIT 1`
      : sql`SELECT u.email
          FROM pages p
          JOIN page_versions v ON v.page_id = p.id AND (v.id = p.live_version_id OR v.id IN (
            SELECT tv.version_id FROM page_test_variants tv JOIN page_tests t ON t.id = tv.test_id WHERE t.page_id = p.id AND t.state = 'running')),
          jsonb_array_elements(v.document -> 'blocks') b JOIN users u ON u.id = b ->> 'userId' AND u.kind = 'person'
          WHERE p.id = ${parts.pageId} AND p.live_version_id IS NOT NULL AND p.archived_at IS NULL AND b ->> 'type' = 'booking' AND b ->> 'id' = ${parts.blockId}
          ORDER BY (v.id = p.live_version_id) DESC LIMIT 1`,
  )) as unknown as Array<{ email: string }>;
  return row?.email ?? null;
}

export async function answerBook(req: Request, token: string, deps: { db: Db }): Promise<Response> {
  if (!rateLimitInfo("growth-book", clientIp(req) ?? "unknown", BOOK_LIMIT).ok) return say(BOOKING_WORDS.tooMany, 429, { "retry-after": "60" });
  if (token === "preview") return say(BOOKING_WORDS.preview, 200);
  const parts = readBookToken(token);
  if (!parts) return say(BOOKING_WORDS.gone, 404);
  const source: BookingSource = parts.from === "email" ? { campaignId: parts.campaignId, contactId: parts.contactId } : { pageId: parts.pageId };
  let member: string | null;
  try {
    member = await memberEmail(deps.db, parts);
  } catch {
    return say(BOOKING_WORDS.wait, 503, { "retry-after": "30" });
  }
  const gone = parts.from === "email" ? BOOKING_WORDS.gone : BOOKING_WORDS.goneOnPage;
  if (!member) return say(gone, 404);
  const page = await bookingPageOf(member);
  if (page === "wait") return say(BOOKING_WORDS.wait, 503, { "retry-after": "30" });
  if (page === "off" || !page.url) return say(gone, 404);
  return new Response(null, { status: 302, headers: { location: withRef(page.url, source), "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } });
}
