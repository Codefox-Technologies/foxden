import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { clampLimit } from "@codefox/shared/list/params";
import { listPeople, SEARCH_LIMIT } from "@/lib/search";

export const dynamic = "force-dynamic";

/** Directory rollup: top people by meeting count, or trigram-fuzzy search when `q` set. */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q") ?? undefined;
  const limit = clampLimit(searchParams.get("limit"), SEARCH_LIMIT);
  const cursor = searchParams.get("cursor") ?? undefined;

  const { people, nextCursor } = await listPeople(ctx, { q, limit, cursor });
  return NextResponse.json({ people, nextCursor });
}
