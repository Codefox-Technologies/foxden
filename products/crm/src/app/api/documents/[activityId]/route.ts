import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { corsacFileForActivity } from "@/modules/documents/corsac-file";
import { attachmentDisposition } from "@/app/api/client-documents/shape";

/**
 * The signed PDF, streamed from Corsac. Keyed on the ACTIVITY, not on the file: an object id from the URL
 * would let anyone with a session ask Corsac for any object Fennec's credential can reach. Fennec checks
 * the session and the access feed; Corsac checks whether Fennec may have the file.
 */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ activityId: string }> }) {
  const user = await requireUser();
  const { activityId } = await ctx.params;
  const result = await corsacFileForActivity(db, activityId, user.email ?? null);
  if (!result.ok) {
    if (result.reason === "not_found") return Response.json({ error: "not found" }, { status: 404 });
    return result.inCorsac ? Response.redirect(result.inCorsac, 302) : Response.json({ error: "unavailable" }, { status: 502 });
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
