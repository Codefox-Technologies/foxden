import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { canViewMeetingById } from "@/lib/db";
import { libraryFiledLink } from "@/lib/library-filed";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** A meeting the viewer cannot see answers 404 like one that does not exist. */
export async function GET(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!(await canViewMeetingById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ filed: await libraryFiledLink(ctx, id) }, { headers: { "cache-control": "no-store" } });
}
