import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db/client";
import { DOOR_PATH } from "@/lib/door/people";
import { openDoorRoom } from "@/lib/door/rooms";
import { DOOR_COOKIE, doorVisitor } from "@/lib/door/session";

/**
 * GET /r/_c/open/<invitation>: leads a signed-in client into one of their rooms, already shown to be theirs. Anybody
 * else, and an invitation that is not theirs, goes back to the door, which says nothing about it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ invitee: string }> }): Promise<Response> {
  const db = getDb();
  const who = await doorVisitor(db, request.cookies.get(DOOR_COOKIE)?.value);
  const opened = who ? await openDoorRoom(db, who, (await params).invitee) : null;
  const response = new NextResponse(null, { status: 303, headers: { location: opened?.path ?? DOOR_PATH, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  if (opened?.visit) response.cookies.set(opened.visit.name, opened.visit.value, opened.visit.options);
  return response;
}
