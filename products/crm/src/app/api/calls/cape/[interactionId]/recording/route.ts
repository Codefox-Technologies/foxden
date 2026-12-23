import { features } from "@/config/env";
import { db } from "@/db/client";
import { getCurrentUser } from "@/lib/session";
import { capeRecording } from "@/modules/calls/cape-recording";
import { attachmentDisposition } from "@/app/api/client-documents/shape";

export const dynamic = "force-dynamic";

/**
 * A Cape call's audio, streamed from Cape on play. What it may fetch is `capeRecording`'s (which
 * `get_call_recording` calls too).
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
      "content-disposition": attachmentDisposition(result.fileName, "inline"),
      "cache-control": "private, no-store",
    },
  });
}
