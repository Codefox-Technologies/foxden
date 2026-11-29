import { isRole } from "@codefox/shared/access";
import { MEMBER_INVITATION_ERROR_STATUS, verifyMemberInvitation } from "@codefox/shared/contracts/provision.ts";
import { accessFeedConfigured } from "@/lib/access/feed";
import { receiveMemberInvitation } from "@/lib/auth/members";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";

/**
 * POST /api/admin/members: Codefox Admin asks Pampas to make one agent
 * (`kind: "agent"`). A person is answered
 * `invited` with nothing written: Pampas makes people at first sign-in.
 *
 * The contract, signature and error vocabulary are
 * `@codefox/shared/contracts/provision.ts`; what happens to the row is
 * `receiveMemberInvitation`. Same secret as the feed and the mirror, bound to
 * this path and to `pampas`, so a signature from either cannot replay here.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  // No secret, nothing to verify a caller against: refuse rather than open up.
  if (!accessFeedConfigured()) {
    return Response.json({ error: "not_configured" }, { status: 404 });
  }

  const verified = verifyMemberInvitation({
    raw: await request.text(),
    headers: request.headers,
    secret: env().CODEFOX_AUTH_FEED_SECRET!,
    app: "pampas",
    nowSec: Date.now() / 1000,
  });
  if (!verified.ok) {
    return Response.json({ error: verified.error }, { status: MEMBER_INVITATION_ERROR_STATUS[verified.error] });
  }
  const { email, role, kind, name } = verified.invitation;
  if (!isRole(role)) return Response.json({ error: "bad_body" }, { status: 400 });

  return Response.json(await receiveMemberInvitation(db, { email, kind, name }), {
    headers: { "cache-control": "no-store" },
  });
}
