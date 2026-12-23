import { NextResponse } from "next/server";
import { revocationCursorSchema, REVOCATION_CURSOR_START } from "@codefox/shared/contracts/revocations.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import { db } from "@/db/client";
import { feedRefusal, verifyFeedGet } from "@/lib/feed-request";
import { readFeed } from "@/modules/feed/service";

/**
 * The access-change feed. **This is how Admin controls the other apps**: Admin is never on a product's request
 * path, so a grant or a revocation has no effect until the product reads it here.
 * HMAC over the timestamp and the full path-with-query, under the *asking app's own* secret:
 * - **`app` is verified, not trusted**, so one product cannot read another's membership.
 * - **The cursor is signed.** Otherwise a captured header could be replayed against `since=<head>`, an empty
 * page that reads as "no revocations" forever.
 * - **Replay is bounded by the timestamp**, not eliminated: it is an idempotent read the caller is entitled
 * to.
 */
export const dynamic = "force-dynamic";

const MAX_LIMIT = 1000;
const DEFAULT_LIMIT = 500;

export async function GET(request: Request) {
  const url = new URL(request.url);

  const app = verifyFeedGet(request, url);
  if (app instanceof Response) return app;

  const sinceRaw = url.searchParams.get("since") ?? REVOCATION_CURSOR_START;
  const since = revocationCursorSchema.safeParse(sinceRaw);
  if (!since.success) {
    return feedRefusal(400, "bad_cursor", "?since= must be a 20-digit zero-padded cursor.");
  }

  // Defaults to `revoked` alone: the first consumers must keep seeing exactly the feed they were written
  // against.
  const kinds = parseKinds(url.searchParams.get("kinds"));
  if (kinds.length === 0) {
    return feedRefusal(400, "bad_kinds", "?kinds= must be a subset of granted,revoked.");
  }

  const limit = clampLimit(url.searchParams.get("limit"), { fallback: DEFAULT_LIMIT, max: MAX_LIMIT });

  const page = await readFeed(db, { app, since: since.data, kinds, limit });

  return NextResponse.json(page, {
    headers: {
      // A cached feed page is an app that stays open to a revoked user. The client asks for `no-store` too, because
      // a proxy can override either end alone.
      "cache-control": "no-store, no-cache, must-revalidate",
    },
  });
}

function parseKinds(raw: string | null): Array<"granted" | "revoked"> {
  if (!raw) return ["revoked"];
  const requested = raw.split(",").map((k) => k.trim());
  const valid = requested.filter((k): k is "granted" | "revoked" =>
    k === "granted" || k === "revoked",
  );
  // One unknown member invalidates the whole parameter: narrowing `granted,revokd` to `granted` would serve a
  // feed missing every revocation.
  return valid.length === requested.length ? valid : [];
}
