import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { VISIT_COOKIE } from "@/lib/outsiders/session";
import { roomNotFound } from "@/lib/rooms/http";
import { lookLogo } from "@/lib/rooms/look";
import { visitRoom } from "@/lib/rooms/visitor";

/**
 * GET /r/<t>/logo: the room's logo from its look's source (lib/rooms/look.ts), to whoever holds a link of the room
 * that answers: an open visit, and the steps on the way in (saying who you are, the code, a room that has closed),
 * which wear the room's look. A link that opens nothing (unknown, revoked, a held or deleted room, a
 * draft) gets the same 404 as any other address of it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const db = getDb();
  const v = await visitRoom(db, (await params).token, (await cookies()).get(VISIT_COOKIE)?.value);
  if (v.step === "gone") return roomNotFound();
  const logo = await lookLogo(db, v.room);
  if (!logo) return roomNotFound();
  return new Response(new Uint8Array(logo.bytes), {
    headers: { "content-type": logo.type, "cache-control": "private, max-age=86400", etag: `"${logo.sha256}"`, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" },
  });
}
