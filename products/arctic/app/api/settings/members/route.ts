import { NextResponse } from "next/server";
import { isRole } from "@codefox/shared/access";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { PLAYGROUND_INVITE_REFUSAL, playgroundOn } from "@/lib/playground";
import { admissionMode, passwordConfigured } from "@/lib/deployment";
import { orgBrand } from "@/lib/org-brand";
import { signInDoorLabel, signInOperator, signInProviders } from "@/lib/signin-providers";
import { externalDirectoryRefusal } from "@/lib/directory";
import { currentExternalDirectory } from "@/lib/directory-server";
import { adminPeopleUrl, peopleFromAdminRefusal, peopleManagedBy } from "@/lib/people-from-admin";
import {
  inviteMember,
  listMembers,
  listPendingInvites,
  MembershipError,
} from "@/lib/members";
import { InvitationRefused } from "@/lib/email-domains";

export const dynamic = "force-dynamic";

/**
 * The org's people, and its outstanding invitations.
 *
 * Admin-only, unlike the notetaker endpoint next door. The notetaker's identity
 * is something every member has a legitimate reason to read — it is what joins
 * their meetings. A colleague's account status is not: who was switched off and
 * when is administrative, and a member reading it learns something about a
 * person rather than about the product.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  }
  return NextResponse.json({
    members: await listMembers(ctx.orgId),
    invites: await listPendingInvites(ctx.orgId),
    viewerId: ctx.userId,
    // Set when who is in is decided elsewhere (`lib/directory.ts`): the panel
    // then draws the link instead of the invite form and the switches.
    externalDirectory: currentExternalDirectory(),
    // Set while Codefox Admin manages people (`lib/people-from-admin.ts`): the
    // panel is then a read-only roster with a link to Admin's People page.
    peopleFromAdmin: peopleManagedBy() === "admin" ? { adminUrl: adminPeopleUrl() } : null,
    // The built-in password door is on: the panel offers reset links, and the
    // invitation copy says the invitee sets a password from the link.
    passwordSignIn: passwordConfigured(),
    // How an invitee gets in, for the invite card's copy: the button they will
    // press, and whether an invitation is the only way in.
    signInWith: signInDoorLabel(signInProviders(), signInOperator((await orgBrand()).orgName)),
    inviteOnly: admissionMode() === "members",
  });
}

/**
 * Invite somebody.
 *
 * The raw token comes back exactly once. Arctic has no transactional mail of
 * its own for this — `lib/email.ts` sends meeting notices, not account mail —
 * so the admin copies the link and sends it however they already talk to the
 * person. Honest about what the product does rather than pretending an email
 * went out.
 */
export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  }
  const fromAdmin = peopleFromAdminRefusal();
  if (fromAdmin) return NextResponse.json({ error: fromAdmin }, { status: 403 });
  // The playground (lib/playground.ts): a workspace is one person's own.
  if (playgroundOn()) return NextResponse.json({ error: PLAYGROUND_INVITE_REFUSAL }, { status: 403 });
  const directory = currentExternalDirectory();
  if (directory) {
    return NextResponse.json({ error: externalDirectoryRefusal(directory) }, { status: 403 });
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* falls through to the validation below */
  }
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!email.includes("@")) {
    return NextResponse.json({ error: "Enter an email address" }, { status: 400 });
  }
  const role = isRole(body.role) ? body.role : "member";

  try {
    const { invite, token } = await inviteMember({
      orgId: ctx.orgId,
      email,
      role,
      invitedBy: ctx.userId,
    });
    await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "invite.created", subjectType: "invite", subjectId: invite.id });
    return NextResponse.json({ invite, token });
  } catch (e) {
    // An address no door of this box would let in: said now, to the sender.
    if (e instanceof InvitationRefused) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: 422 });
    }
    if (e instanceof MembershipError) {
      return NextResponse.json({ error: e.message }, { status: 409 });
    }
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not create the invitation" },
      { status: 400 },
    );
  }
}
