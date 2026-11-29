import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { markRead } from "@/lib/notifications";
import { idsOf } from "../ids";

/**
 * POST /api/notifications/read: mark the person's rows read, `{ ids }` or all
 * of them. Scoped to the session's person, so anyone else's ids are a no-op.
 */
export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ marked: await markRead(ctx.userId, await idsOf(req)) });
}
