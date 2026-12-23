import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { appBaseOr, passwordConfigured } from "@/lib/deployment";
import { createResetLink, RESET_TTL_HOURS } from "@/lib/password-accounts";
import { peopleFromAdminRefusal } from "@/lib/people-from-admin";

export const dynamic = "force-dynamic";

/**
 * The raw token is returned once and stored only as a digest; the link dies after RESET_TTL_HOURS or its first
 * use, and a newer one retires it. Arctic sends no account mail, so the admin passes the link on.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") return NextResponse.json({ error: "Managers only" }, { status: 403 });
  // Admin manages people here, so how a person gets back in is Admin's too.
  const fromAdmin = peopleFromAdminRefusal();
  if (fromAdmin) return NextResponse.json({ error: fromAdmin }, { status: 403 });
  if (!passwordConfigured()) {
    return NextResponse.json({ error: "Password sign-in is off on this install" }, { status: 409 });
  }
  const { id } = await params;
  const link = await createResetLink({ orgId: ctx.orgId, userId: id, createdBy: ctx.userId });
  if (!link) return NextResponse.json({ error: "Member not found or switched off" }, { status: 404 });
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "member.reset_link_created", subjectType: "user", subjectId: id });
  const base = appBaseOr(req.url);
  return NextResponse.json({
    url: `${base}/signin?reset=${link.token}`,
    expiresAt: link.expiresAt,
    ttlHours: RESET_TTL_HOURS,
  });
}
