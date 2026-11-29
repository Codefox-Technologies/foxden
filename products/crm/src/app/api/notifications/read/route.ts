import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { markRead } from "@/modules/notifications/feed";
import { idsOf } from "../ids";

export const runtime = "nodejs";

/** POST /api/notifications/read: mark `{ ids }` read, or every row with no ids. Scoped to the session's person. */
export async function POST(req: Request): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ marked: await markRead(db, user.id, await idsOf(req)) });
}
