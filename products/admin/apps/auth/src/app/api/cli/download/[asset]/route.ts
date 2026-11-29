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
 * `GET /api/cli/download/:asset` — the only way to get the foxden binary.
 *
 * The whole point: nobody outside Codefox can download the CLI, and nobody
 * inside it needs a GitHub token to. Releases are private, GitHub cannot grant
 * release assets without granting the repository (assets live under
 * Contents), so a PAT handed to a tester is a copy of the monorepo handed to a
 * tester. That PAT now lives in exactly one place — this app's environment —
 * and callers present a credential of ours instead:
 *
 *   Authorization: Bearer <cli token>     an operator who has run `foxden login`
 *   X-Foxden-Install-Code: <code>         someone we minted a code for
 *
 * Anything else gets 401 and no bytes. Every success and every refusal is
 * rate-limited per IP and written to the audit log, so "who has our CLI" is a
 * question with an answer.
 *
 * `?tag=` selects a release (`latest` by default). The asset name is checked
 * against an allowlist rather than a pattern: this is a path segment from an
 * unauthenticated request turning into a GitHub asset name, and "any asset on
 * any release" is a broader grant than either credential is meant to buy.
 */
export const dynamic = "force-dynamic";

/**
 * Per-IP. One install pulls four assets (binary + SHA256SUMS + .sig + .pem)
 * and may retry, so the ceiling is well above a legitimate install and well
 * below anything that looks like enumeration.
 */
const limiter = rateLimiter({ limit: 30, windowMs: 60 * 60_000 });

interface Caller {
  kind: "cli-token" | "install-code";
  /** The identity behind a CLI token; null for an install code (the recipient
   * usually has no account here, which is why the code exists). */
  identityId: string | null;
  /** For the audit row: which org this download is attributable to. */
  orgId: string | null;
  credentialId: string | null;
  /** The install code itself, held until the stream has started: a use is
   * spent on bytes served, never on a 503. See `peekInstallCode`. */
  code?: string;
}

/**
 * Refusals are deliberately uniform: a 401 with the same body whether the
 * credential was absent, expired, revoked, spent, or never existed. The
 * difference is in the audit log, where it is useful, not in the response,
 * where it would be a probing oracle.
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
    // A presented-but-invalid bearer token is not retried as a code: the
    // caller told us which credential they meant.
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

  // Shape checks BEFORE authentication, and they leak nothing: whether
  // "foxden-linux-x64" is a valid asset name is not a secret, and refusing
  // early keeps a malformed request from spending a use of an install code.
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

    // Spend the use now, with the bytes in hand. `authenticate` only checked
    // the code was spendable; the atomic UPDATE is what refuses the second of
    // two callers racing for its last use, and that refusal is still a 401.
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
        // The tag actually served, so a client that asked for `latest` can
        // report (and pin) what it got.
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
