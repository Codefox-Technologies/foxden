import { isRole } from "@codefox/shared/access";
import {
  MEMBER_INVITATION_ERROR_STATUS,
  verifyMemberInvitation,
} from "@codefox/shared/contracts/provision.ts";
import { accessFeedConfigured } from "@/lib/access/feed";
import { receiveMemberInvitation } from "@/lib/auth/invite";
import { config } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";

/**
 * POST /api/admin/members: Codefox Admin asks Culpeo to make one agent (`kind: "agent"`),
 * or reports a person it expects to sign in later (nothing is written for a person).
 *
 * The contract, signature and error vocabulary are `@codefox/shared/contracts/provision.ts`; what happens to the
 * row is `receiveMemberInvitation`. Same secret as the feed and the mirror, bound to this path and to
 * `communications`, so a signature from either cannot replay here.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  // No secret, nothing to verify a caller against: refuse rather than open up.
  const secret = config().CODEFOX_AUTH_FEED_SECRET;
  if (!accessFeedConfigured() || !secret) {
    return Response.json({ error: "not_configured" }, { status: 404 });
  }

  const verified = verifyMemberInvitation({
    raw: await request.text(),
    headers: request.headers,
    secret,
    app: "communications",
    nowSec: Date.now() / 1000,
  });
  if (!verified.ok) {
    return Response.json(
      { error: verified.error },
      { status: MEMBER_INVITATION_ERROR_STATUS[verified.error] },
    );
  }
  const { email, role, kind, name } = verified.invitation;
  if (!isRole(role)) return Response.json({ error: "bad_body" }, { status: 400 });

  return Response.json(await receiveMemberInvitation(getDatabase(), { email, role, kind, name }), {
    headers: { "cache-control": "no-store" },
  });
}
