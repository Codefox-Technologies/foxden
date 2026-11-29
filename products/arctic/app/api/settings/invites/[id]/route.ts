import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { externalDirectoryRefusal } from "@/lib/directory";
import { currentExternalDirectory } from "@/lib/directory-server";
import { peopleFromAdminRefusal } from "@/lib/people-from-admin";
import { revokeInvite } from "@/lib/members";

export const dynamic = "force-dynamic";

/**
 * Withdraw an invitation.
 *
 * Idempotent, and deliberately answers 204 whether or not there was anything
 * live to revoke: an admin clicking Revoke twice has got what they wanted both
 * times, and a 404 on the second click would report a problem that does not
 * exist.
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  }
  const fromAdmin = peopleFromAdminRefusal();
  if (fromAdmin) return NextResponse.json({ error: fromAdmin }, { status: 403 });
  const directory = currentExternalDirectory();
  if (directory) {
    return NextResponse.json({ error: externalDirectoryRefusal(directory) }, { status: 403 });
  }
  const { id } = await params;
  await revokeInvite(ctx.orgId, id);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "invite.revoked", subjectType: "invite", subjectId: id });
  return new NextResponse(null, { status: 204 });
}
