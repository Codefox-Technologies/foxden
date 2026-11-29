import { features } from "@/config/env";
import { db } from "@/db/client";
import { getCurrentUser } from "@/lib/session";
import { capeRecording } from "@/modules/calls/cape-recording";

export const dynamic = "force-dynamic";

/**
 * `GET /api/calls/cape/[interactionId]/recording`: a Cape call's audio, streamed from Cape when somebody presses
 * play. What it may fetch and why is `capeRecording` (which `get_call_recording` calls too).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ interactionId: string }> }) {
  if (!features.capeLink()) return Response.json({ error: "cape link not configured" }, { status: 503 });
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { interactionId } = await ctx.params;
  const result = await capeRecording(db, { interactionId }, user.email ?? null);
  if (!result.ok) {
    if (result.reason === "off") return Response.json({ error: "cape link not configured" }, { status: 503 });
    if (result.reason === "not_found") return Response.json({ error: "not found" }, { status: 404 });
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
  return new Response(new Uint8Array(result.bytes), {
    headers: {
      "content-type": result.contentType,
      "content-length": String(result.bytes.byteLength),
      "content-disposition": `inline; filename="${result.fileName.replace(/[\r\n"\\]/g, "")}"`,
      "cache-control": "private, no-store",
    },
  });
}
