import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { placesForMeeting, refused } from "@/lib/work";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const said = await placesForMeeting(ctx, (await params).id);
  return refused(said) ? NextResponse.json({ error: said.error }, { status: said.status }) : NextResponse.json(said, { headers: { "cache-control": "no-store" } });
}
