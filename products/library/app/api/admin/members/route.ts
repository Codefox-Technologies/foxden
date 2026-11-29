import { MEMBER_INVITATION_ERROR_STATUS, verifyMemberInvitation } from "@codefox/shared/contracts/provision.ts";
import { accessFeedConfigured } from "@/lib/access/feed";
import { receiveMemberInvitation } from "@/lib/auth/members";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";

/**
 * POST /api/admin/members: Foxden Admin asks Library to take one person, or to make one agent's
 * account (`kind: "agent"`, answered `created`, filed beside its owner). The contract, signature and
 * error vocabulary are `@codefox/shared/contracts/provision.ts`; what happens to the row is
 * `receiveMemberInvitation`. Signed with the feed's secret over this path and `library`, so a signature
 * from the feed or the mirror cannot replay here. The role the schema checked is admission only, as at
 * a first sign-in: Library's own roles decide what anyone does here, and an agent is always a member.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  // No secret, nothing to verify a caller against: refuse rather than open up.
  if (!accessFeedConfigured()) return Response.json({ error: "not_configured" }, { status: 404 });

  const verified = verifyMemberInvitation({
    raw: await request.text(),
    headers: request.headers,
    secret: env().CODEFOX_AUTH_FEED_SECRET!,
    app: "library",
    nowSec: Date.now() / 1000,
  });
  if (!verified.ok) return Response.json({ error: verified.error }, { status: MEMBER_INVITATION_ERROR_STATUS[verified.error] });

  const answer = await receiveMemberInvitation(getDb(), verified.invitation);
  const status = "error" in answer ? MEMBER_INVITATION_ERROR_STATUS[answer.error] : 200;
  return Response.json(answer, { status, headers: { "cache-control": "no-store" } });
}
