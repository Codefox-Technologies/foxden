import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { listMembers } from "@/lib/members";

export const dynamic = "force-dynamic";

/**
 * The org's active members, for the meeting share picker. Distinct from
 * `/api/settings/members` (admin-only, the People surface): any signed-in
 * member may open a share picker on a meeting they own, so this is gated to the
 * session only and returns the minimum a picker needs — id, name, email.
 * Deactivated members are dropped: you cannot meaningfully share with someone
 * who cannot sign in.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const members = (await listMembers(ctx.orgId))
    .filter((m) => m.status === "active")
    .map((m) => ({ id: m.id, name: m.name ?? null, email: m.email }));
  return NextResponse.json({ members });
}
