import { sql } from "drizzle-orm";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { clientIp } from "@/lib/auth/request-guard";
import type { Db } from "@/lib/db/client";
import { recordClick, recordOpen } from "./record";
import { readClickToken, readOpenToken } from "./tokens";
import { LINK_GONE } from "./words";

/**
 * The two public answers a tracked email's reader meets, with no session and no cookie.
 * A click (`/c/<token>`) answers `302` to the destination stored for the token's link, never one from the request, so
 * the address cannot be made to send anyone anywhere else; a forged, changed or unknown token never redirects. The
 * click is recorded after the answer has gone, and a failure to record still sends the reader on. A link's
 * destination never changes once its send has started, so it is kept in memory.
 * An open (`/o/<token>.gif`) always answers the image, never cached, and records only a token this server signed.
 * Past the limit a click is answered 429 and an open the image, and neither is recorded.
 */

export const TRACK_LIMITS = { clicks: { max: 300, windowMs: 60_000 }, opens: { max: 1200, windowMs: 60_000 } } as const;

const PLAIN = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "content-type": "text/plain; charset=utf-8" } as const;

export const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

export interface TrackDeps {
  db: Db;
  /** Next's `after`; a test runs it at once or keeps it. */
  later: (task: () => Promise<void>) => void;
  now?: () => Date;
}

const DESTINATIONS = new Map<string, string>();
const KEEP = 10_000;

/** A tracked link's stored destination, or null when there is none. */
export async function destinationOf(db: Db, linkId: string): Promise<string | null> {
  const known = DESTINATIONS.get(linkId);
  if (known) return known;
  const [row] = (await db.execute(sql`SELECT destination FROM campaign_links WHERE id = ${linkId} AND untracked IS NULL`)) as unknown as Array<{ destination: string }>;
  if (!row) return null;
  if (DESTINATIONS.size >= KEEP) DESTINATIONS.delete(DESTINATIONS.keys().next().value!);
  DESTINATIONS.set(linkId, row.destination);
  return row.destination;
}

export const forgetDestinations = (): void => DESTINATIONS.clear();

export function linkGone(): Response {
  return new Response(`${LINK_GONE.title}. ${LINK_GONE.description}`, { status: 404, headers: PLAIN });
}

function log(what: string, err: unknown): void {
  console.error(`[growth] ${what} could not be recorded: ${err instanceof Error ? err.message : String(err)}`);
}

export async function answerClick(req: Request, token: string, deps: TrackDeps): Promise<Response> {
  const ip = clientIp(req) ?? "unknown";
  if (!rateLimitInfo("growth-click", ip, TRACK_LIMITS.clicks).ok) {
    return new Response("Too many links were opened from here in the last minute. Wait a minute, then open it again.", { status: 429, headers: { ...PLAIN, "retry-after": "60" } });
  }
  const parts = readClickToken(token);
  if (!parts) return linkGone();
  let destination: string | null;
  try {
    destination = await destinationOf(deps.db, parts.linkId);
  } catch {
    return new Response("This page cannot be opened just now. Try the link again in a minute.", { status: 503, headers: { ...PLAIN, "retry-after": "30" } });
  }
  if (!destination) return linkGone();
  const at = deps.now?.() ?? new Date();
  const userAgent = req.headers.get("user-agent");
  // Revenue's tags and join handle for a link to one of the company's own sites (`lib/revenue/decorate.ts`): added on the
  // way, so the email never changes; the stored destination stays as it is. Anything wrong there sends people on plain.
  const { decorate } = await import("@/lib/revenue/decorate");
  const decorated = await decorate(deps.db, destination, parts).catch(() => ({ url: destination, handle: null }));
  deps.later(async () => {
    try {
      await recordClick(deps.db, { ...parts, at, userAgent });
    } catch (err) {
      log("a click", err);
    }
    if (decorated.handle) {
      try {
        const { keepHandle } = await import("@/lib/revenue/join-handles");
        await keepHandle(deps.db, { ...decorated.handle, at });
      } catch (err) {
        log("a join handle", err);
      }
    }
    // The handle that makes the person who clicked someone a survey knows (`gk`).
    const known = "known" in decorated ? decorated.known : null;
    if (known) {
      try {
        const { keepKnownHandle } = await import("@/lib/feedback/known");
        await keepKnownHandle(deps.db, { ...known, at });
      } catch (err) {
        log("a known handle", err);
      }
    }
  });
  return new Response(null, { status: 302, headers: { location: decorated.url, "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } });
}

export function answerOpen(req: Request, token: string, deps: TrackDeps): Response {
  const parts = readOpenToken(token);
  const ip = clientIp(req) ?? "unknown";
  if (parts && rateLimitInfo("growth-open", ip, TRACK_LIMITS.opens).ok) {
    const at = deps.now?.() ?? new Date();
    const userAgent = req.headers.get("user-agent");
    deps.later(async () => {
      try {
        await recordOpen(deps.db, { ...parts, at, userAgent });
      } catch (err) {
        log("an open", err);
      }
    });
  }
  return new Response(new Uint8Array(PIXEL), {
    status: 200,
    headers: {
      "content-type": "image/gif",
      "content-length": String(PIXEL.length),
      "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
      pragma: "no-cache",
      expires: "0",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}
