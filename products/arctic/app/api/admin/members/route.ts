import { NextResponse } from "next/server";
import { isRole } from "@codefox/shared/access";
import {
  MEMBER_INVITATION_ERROR_STATUS,
  verifyMemberInvitation,
} from "@codefox/shared/contracts/provision.ts";
import { accessFeedConfigured } from "@/lib/access";
import { adminFeed } from "@/lib/admin-feed";
import { playgroundOn } from "@/lib/playground";
import { dbConfigured } from "@/lib/db";
import { receiveMemberInvitation } from "@/lib/members";
import { InvitationRefused } from "@/lib/email-domains";
import { domainOf, ensureOrg, OrgDomainMismatch, orgIdForEmailDomain } from "@/lib/tenancy";

/**
 * POST /api/admin/members: Codefox Admin asks Arctic to invite one person,
 * or to create one agent's user (`kind: "agent"`, answered `created`).
 *
 * Admin imports a customer's people and grants them Arctic; this is how they
 * appear on Settings → People before their first sign-in, with the role Admin
 * chose. The contract, signature and error vocabulary are
 * `@codefox/shared/contracts/provision.ts`; what happens to the row is
 * `receiveMemberInvitation`. Same secret as the feed and the mirror, bound to
 * this path and to `recall`, so a signature from either cannot replay here.
 * `middleware.ts` excludes this path by name: a session redirect would answer
 * the console with a sign-in page.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  // No secret, nothing to verify a caller against: refuse rather than open up.
  // No database (the in-memory demo mode), nowhere to keep an invitation.
  if (!accessFeedConfigured() || !dbConfigured()) {
    return NextResponse.json({ error: "not_configured" }, { status: 404 });
  }
  // The playground (lib/playground.ts) files nobody by email domain and takes
  // no second person into a workspace, Admin's invitations included.
  if (playgroundOn()) return NextResponse.json({ error: "not_configured" }, { status: 404 });

  const verified = verifyMemberInvitation({
    raw: await request.text(),
    headers: request.headers,
    secret: adminFeed()!.secret,
    app: "recall",
    nowSec: Date.now() / 1000,
  });
  if (!verified.ok) {
    return NextResponse.json(
      { error: verified.error },
      { status: MEMBER_INVITATION_ERROR_STATUS[verified.error] },
    );
  }
  const { email, role, name, kind } = verified.invitation;
  if (!isRole(role)) return NextResponse.json({ error: "bad_body" }, { status: 400 });

  // The org sign-in will put them in — `upsertOrgAndUser` claims the invitation
  // from exactly this org, so an invitation filed anywhere else is never seen.
  // An agent's row is made now rather than at a sign-in, so its org must exist
  // now too; a person's org is still made by their first sign-in.
  try {
    const orgId = kind === "agent" ? await ensureOrg(domainOf(email)) : orgIdForEmailDomain(domainOf(email));
    return NextResponse.json(await receiveMemberInvitation({ orgId, email, role, name, kind }), {
      headers: { "cache-control": "no-store" },
    });
  } catch (e) {
    // Reachable only on a box that is not signing in through Codefox Auth
    // (`addressAdmitted`): the invitation would be refused at every door.
    if (e instanceof InvitationRefused) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: 422 });
    }
    // The address's derived org id already belongs to another domain: the
    // same refusal sign-in gives it, said to Admin instead of a 500.
    if (e instanceof OrgDomainMismatch) {
      return NextResponse.json({ error: e.message, code: "org_domain_mismatch" }, { status: 422 });
    }
    throw e;
  }
}
