import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getCurrentAdmin } from "@/lib/session";
import { readIds, sameOrigin } from "@/modules/notifications/http";
import { markRead } from "@/modules/notifications/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/notifications/read: mark the person's notifications read. Body `{ ids }` marks that set; no body marks
 * all of them. Always scoped to the session's identity, so another person's ids are a no-op rather than a leak.
 */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const marked = await markRead(db, admin.identityId, await readIds(req));
  return NextResponse.json({ marked });
}
