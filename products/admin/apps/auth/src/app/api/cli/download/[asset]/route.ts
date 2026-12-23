import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";
import { validateCliToken } from "@/modules/device/service";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import {
  assetStream,
  isDownloadableAsset,
  isValidTag,
  peekInstallCode,
  redeemInstallCode,
  ReleaseUnavailable,
} from "@/modules/cli-artifacts/service";
import { bearer } from "@/app/api/cli/whoami/route";

/**
 * The CLI binary. Releases are private and GitHub cannot grant assets without the repository, so the GitHub
 * token lives only here and callers present one of ours:
 * Authorization: Bearer <cli token>, or X-Foxden-Install-Code: <code>
 * Anything else gets 401 and no bytes. Every success and refusal is rate-limited per IP and written to the
 * audit log.
 * The asset name is checked against an allowlist, never a pattern: it is a path segment from an
 * unauthenticated request.
 */
export const dynamic = "force-dynamic";

/** One install pulls four assets and may retry, so the ceiling is well above that and well below enumeration. */
const limiter = rateLimiter({ limit: 30, windowMs: 60 * 60_000 });

interface Caller {
  kind: "cli-token" | "install-code";
  /** Null for an install code: the recipient usually has no account here. */
  identityId: string | null;
  orgId: string | null;
  credentialId: string | null;
  /** Held until the stream has started: a use is spent on bytes served, never on a 503. See `peekInstallCode`. */
  code?: string;
}

/**
 * The same 401 whether the credential was absent, expired, revoked, spent or never existed. The difference is
 * only in the audit log; in the response it would be a probing oracle.
 */
function unauthorized() {
  return NextResponse.json(
    { error: "unauthorized", message: "A foxden install code or a signed-in CLI token is required." },
    { status: 401, headers: { "Cache-Control": "no-store" } },
  );
}

async function authenticate(request: Request): Promise<Caller | null> {
  const token = bearer(request);
  if (token) {
    const identity = await validateCliToken(db, token);
    if (identity) {
      return {
        kind: "cli-token",
        identityId: identity.identityId,
        orgId: identity.orgId,
        credentialId: null,
      };
    }
    // A presented but invalid bearer token is not retried as a code.
    return null;
  }

  const code = request.headers.get("x-foxden-install-code")?.trim();
  if (!code) return null;
  const live = await peekInstallCode(db, code);
  if (!live) return null;
  return { kind: "install-code", identityId: null, orgId: live.orgId, credentialId: live.id, code };
}

export async function GET(request: Request, context: { params: Promise<{ asset: string }> }) {
  const ip = clientIp(request);
  if (limiter.limited(ip, Date.now())) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } });
  }

  const { asset } = await context.params;
  const tag = new URL(request.url).searchParams.get("tag") ?? "latest";

  // Before authentication, and it leaks nothing: a valid asset name is no secret, and a malformed request never
  // spends a use of a code.
  if (!isDownloadableAsset(asset)) {
    return NextResponse.json({ error: "unknown_asset" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  if (!isValidTag(tag)) {
    return NextResponse.json({ error: "invalid_tag" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const caller = await authenticate(request);
  if (!caller) {
    await writeAudit(db, {
      actorIdentityId: null,
      action: "cli_artifact.refused",
      entityType: "cli_artifact",
      entityId: asset,
      after: { ip, tag, reason: "no valid credential" },
    }).catch(() => {});
    return unauthorized();
  }

  try {
    const streamed = await assetStream(asset, tag);

    // Spend the use now, with the bytes in hand. The atomic UPDATE refuses the second of two callers racing for
    // the last use, and that is still a 401.
    if (caller.code !== undefined) {
      const redeemed = await redeemInstallCode(db, caller.code, ip);
      if (!redeemed) {
        await streamed.body.cancel().catch(() => {});
        await writeAudit(db, {
          actorIdentityId: null,
          action: "cli_artifact.refused",
          entityType: "cli_artifact",
          entityId: asset,
          after: { ip, tag, reason: "install code spent before the stream started" },
        }).catch(() => {});
        return unauthorized();
      }
    }

    await writeAudit(db, {
      actorIdentityId: caller.identityId,
      action: "cli_artifact.downloaded",
      entityType: "cli_artifact",
      entityId: asset,
      after: {
        ip,
        tag: streamed.tag,
        via: caller.kind,
        orgId: caller.orgId,
        installCodeId: caller.credentialId,
      },
    }).catch(() => {});

    return new NextResponse(streamed.body, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${asset}"`,
        ...(streamed.size ? { "Content-Length": streamed.size } : {}),
        "X-Foxden-Tag": streamed.tag,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ReleaseUnavailable) {
      return NextResponse.json(
        { error: "release_unavailable", message: error.message },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
    throw error;
  }
}
