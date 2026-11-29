import { isRole } from "@codefox/shared/access";
import {
  MEMBER_INVITATION_ERROR_STATUS,
  verifyMemberInvitation,
} from "@codefox/shared/contracts/provision.ts";
import { accessFeedConfigured } from "@/lib/access/feed";
import { receiveMemberInvitation } from "@/lib/auth/invite";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { playgroundOn } from "@/lib/playground";

/**
 * POST /api/admin/members: Codefox Admin asks Corsac to invite one person,
 * or to make one agent (`kind: "agent"`).
 *
 * Admin imports a customer's people and grants them Corsac; this is how they
 * appear on Settings → People before their first sign-in, with the role Admin
 * chose. The contract, signature and error vocabulary are
 * `@codefox/shared/contracts/provision.ts`; what happens to the row is
 * `receiveMemberInvitation`. Same secret as the feed and the mirror, bound to
 * this path and to `corsac`, so a signature from either cannot replay here.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  // No secret, nothing to verify a caller against: refuse rather than open up.
  // The playground takes no invitation from anyone (lib/playground.ts): its
  // members arrive by signing in with Codefox, as members, and nothing else.
  if (!accessFeedConfigured() || playgroundOn()) {
    return Response.json({ error: "not_configured" }, { status: 404 });
  }

  const verified = verifyMemberInvitation({
    raw: await request.text(),
    headers: request.headers,
    secret: env().CODEFOX_AUTH_FEED_SECRET!,
    app: "corsac",
    nowSec: Date.now() / 1000,
  });
  if (!verified.ok) {
    return Response.json(
      { error: verified.error },
      { status: MEMBER_INVITATION_ERROR_STATUS[verified.error] },
    );
  }
  const { email, role, kind, name, ownerAppUserId } = verified.invitation;
  if (!isRole(role)) return Response.json({ error: "bad_body" }, { status: 400 });

  // An agent is made here and answered `created`; a person is invited (0033).
  return Response.json(await receiveMemberInvitation(db, { email, role, kind, name, ownerAppUserId }), {
    headers: { "cache-control": "no-store" },
  });
}
