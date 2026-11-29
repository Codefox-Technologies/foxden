import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { corsacFileForActivity } from "@/modules/documents/corsac-file";
import { attachmentDisposition } from "@/app/api/client-documents/shape";

/**
 * `GET /api/documents/[activityId]` — the signed PDF behind a "Signed — …"
 * activity, streamed from Corsac.
 *
 * **Keyed on the ACTIVITY, not on the file.** The ref that names the object
 * lives on the activity row, and the activity is the thing this app has already
 * decided a signed-in user may see. Accepting an object id from the URL instead
 * would let anyone with a session ask Corsac for any object Fennec's credential
 * can reach — the credential is Fennec's, so the only thing standing between a
 * session and another org's contract would be a string nobody checked.
 *
 * Fennec's half of the decision is the one every page makes — signed in here,
 * and not refused by the access feed; Corsac's half is "may Fennec have this
 * file at all". Neither product is asked to enforce the other's rules.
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
