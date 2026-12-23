import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db/client";
import { isDoorApp, wayInto } from "@/lib/door/apps";
import { DOOR_PATH } from "@/lib/door/people";
import { DOOR_COOKIE, doorVisitor } from "@/lib/door/session";

/**
 * GET /r/_c/go/<app>/<waiting|shared|new>/<id>: into something another app holds for this client. The app gives the way in
 * for this one press; it is followed at once and never drawn on a page. Anything not theirs leads back to the door.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ app: string; what: string; id: string }> }): Promise<Response> {
  const { app, what, id } = await params;
  const who = await doorVisitor(getDb(), request.cookies.get(DOOR_COOKIE)?.value);
  const url = who && isDoorApp(app) && (what === "waiting" || what === "shared" || what === "new") && id.length <= 200 ? await wayInto(app, who, what, id) : null;
  return new NextResponse(null, { status: 303, headers: { location: url ?? DOOR_PATH, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
