import { NextResponse } from "next/server";
import {
  MEMBER_INVITATION_ERROR_STATUS,
  verifyMemberInvitation,
} from "@codefox/shared/contracts/provision.ts";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { membershipFromGrant } from "@/modules/access/people-from-admin";
import { receiveMemberInvitation } from "@/modules/auth/members";

/**
 * POST /api/admin/members — Codefox Admin asks Fennec to invite one person.
 *
 * Admin imports a customer's people and grants them Fennec; this is how they
 * appear on Settings → People before their first sign-in, with the role Admin
 * chose. The contract, signature and error vocabulary are
 * `@codefox/shared/contracts/provision.ts`; what happens to the row is
 * `receiveMemberInvitation`. An agent (`kind: "agent"`) is the one case that
 * makes a user row here, since it never signs in. Same secret as the feed and
 * the mirror, bound to this path and to `fennec`, so a signature from either
 * cannot replay here.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  // No secret, nothing to verify a caller against: refuse rather than open up.
  if (!features.accessFeed()) {
    return NextResponse.json({ error: "not_configured" }, { status: 404 });
  }

  const verified = verifyMemberInvitation({
    raw: await request.text(),
    headers: request.headers,
    secret: env().CODEFOX_AUTH_FEED_SECRET!,
    app: "fennec",
    nowSec: Date.now() / 1000,
  });
  if (!verified.ok) {
    return NextResponse.json(
      { error: verified.error },
      { status: MEMBER_INVITATION_ERROR_STATUS[verified.error] },
    );
  }
  const { email, role, name, kind } = verified.invitation;
  // Admin's `manager` is a member who sees the team; a word Fennec has no meaning for is refused.
  const granted = membershipFromGrant(role);
  if (!granted) return NextResponse.json({ error: "bad_body" }, { status: 400 });

  return NextResponse.json(await receiveMemberInvitation(db, { email, role: granted.role, seesTeam: granted.seesTeam, name, kind }), {
    headers: { "cache-control": "no-store" },
  });
}
