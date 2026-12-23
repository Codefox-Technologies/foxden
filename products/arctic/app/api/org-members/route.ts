import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { listMembers } from "@/lib/members";

export const dynamic = "force-dynamic";

/**
 * Any signed-in member may open a share picker, so this returns only id, name and email, and drops deactivated
 * members: they cannot sign in to see what is shared.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const members = (await listMembers(ctx.orgId))
    .filter((m) => m.status === "active")
    .map((m) => ({ id: m.id, name: m.name ?? null, email: m.email }));
  return NextResponse.json({ members });
}
