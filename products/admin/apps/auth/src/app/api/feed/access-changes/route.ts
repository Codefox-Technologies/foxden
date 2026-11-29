import { NextResponse } from "next/server";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import {
  DEFAULT_MAX_SKEW_SECONDS,
  TIMESTAMP_HEADER,
  feedSigningPayload,
} from "@codefox/shared/contracts/feed-client.ts";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { revocationCursorSchema, REVOCATION_CURSOR_START } from "@codefox/shared/contracts/revocations.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import { feedSecretFor, verifyFeedSignature } from "@/config/env";
import { db } from "@/db/client";
import { readFeed } from "@/modules/feed/service";

/**
 * The access-change feed. **This endpoint is how the console controls the other
 * apps** — Codefox Admin is never on a product's request path, so a grant or a
 * revocation has no effect at all until the product reads it here.
 *
 * Authentication is an HMAC over the timestamp and the full path-with-query,
 * using the *asking app's own* secret. Three consequences worth stating:
 *
 *  - **The `app` parameter is not trusted, it is verified.** The signature only
 *    checks out under the secret belonging to the app named in the query, so
 *    Arctic's credentials cannot read Fennec's feed — which is the membership
 *    of Codefox's own CRM.
 *  - **The cursor is signed.** Signing the timestamp alone would let a captured
 *    header be replayed against `since=<head>`, which returns an empty page —
 *    indistinguishable, to the consumer, from "no revocations", forever.
 *  - **Replay is bounded by the timestamp**, not eliminated. Within the skew
 *    window a captured request can be repeated; it is an idempotent read of a
 *    feed the caller is entitled to, so the exposure is nil and the alternative
 *    (server-side nonces) is state on a hot path for no gain.
 */
export const dynamic = "force-dynamic";

const MAX_LIMIT = 1000;
const DEFAULT_LIMIT = 500;

export async function GET(request: Request) {
  const url = new URL(request.url);

  const app = url.searchParams.get("app");
  if (!app || !APP_IDS.includes(app as AppId)) {
    return refuse(400, "unknown_app", "?app= must name a known product.");
  }

  if (!feedSecretFor(app)) {
    // An app with no feed secret on this box (always `management` — the
    // console reads its own tables). Refusing here rather than falling
    // through to another app's key is the point of per-app secrets.
    return refuse(403, "no_feed_secret", `no feed credential is issued for ${app}.`);
  }

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) {
    return refuse(401, "bad_timestamp", `${TIMESTAMP_HEADER} is required.`);
  }

  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) {
    return refuse(401, "stale_request", "request timestamp is outside the allowed window.");
  }

  // The signed string is the path exactly as it arrived, query included — the
  // same string the client built. Reconstructing it from parsed parameters
  // would re-order them and every signature would fail.
  const pathWithQuery = url.pathname + url.search;
  if (
    !verifyFeedSignature(
      app,
      feedSigningPayload(timestamp, pathWithQuery),
      request.headers.get(SIGNATURE_HEADER),
    )
  ) {
    return refuse(401, "bad_signature", "signature did not verify.");
  }

  const sinceRaw = url.searchParams.get("since") ?? REVOCATION_CURSOR_START;
  const since = revocationCursorSchema.safeParse(sinceRaw);
  if (!since.success) {
    return refuse(400, "bad_cursor", "?since= must be a 20-digit zero-padded cursor.");
  }

  // Defaults to `revoked` alone. That is deliberate back-compat: the
  // revocation-only consumers that shipped first must keep seeing exactly the
  // feed they were written against, and a client that wants grants says so.
  const kinds = parseKinds(url.searchParams.get("kinds"));
  if (kinds.length === 0) {
    return refuse(400, "bad_kinds", "?kinds= must be a subset of granted,revoked.");
  }

  const limit = clampLimit(url.searchParams.get("limit"), { fallback: DEFAULT_LIMIT, max: MAX_LIMIT });

  const page = await readFeed(db, { app: app as AppId, since: since.data, kinds, limit });

  return NextResponse.json(page, {
    headers: {
      // A cached feed page is an app that stays open to a revoked user for the
      // length of the TTL. The client asks for `no-store` too; both ends say it
      // because either end alone can be overridden by a proxy in between.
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
  // Any unrecognised member invalidates the whole parameter rather than being
  // dropped: silently narrowing `granted,revokd` to `granted` would serve a
  // consumer a feed missing every revocation, which is the one failure this
  // system must never have.
  return valid.length === requested.length ? valid : [];
}

/** Refusals carry a code and no detail beyond what the caller already knows.
 *  An unauthenticated caller learning *why* their signature failed learns about
 *  our clock and our key layout. */
function refuse(status: number, code: string, message: string) {
  return NextResponse.json({ error: code, message }, { status, headers: { "cache-control": "no-store" } });
}
