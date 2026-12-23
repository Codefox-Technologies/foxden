import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { searchMeetings } from "@/lib/search";

export const dynamic = "force-dynamic";

/** `q` is never logged (it may hold personal details), only its length and the org id. */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const q = new URL(req.url).searchParams.get("q") ?? undefined;
  try {
    const { results } = await searchMeetings(ctx, { q });
    return NextResponse.json({ results });
  } catch (err) {
    console.error("[search] failed org=%s q.len=%d", ctx.orgId, q?.length ?? 0, err);
    return NextResponse.json({ error: "Search failed" }, { status: 500 });
  }
}
