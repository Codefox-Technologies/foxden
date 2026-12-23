import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { knowledgeIdInputSchema } from "@/lib/http/knowledge";
import { routeResponse } from "@/lib/http/response";
import { getKnowledgeVersionOriginal } from "@/lib/knowledge/service";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = knowledgeIdInputSchema.parse(await context.params);
    const { original, mediaType, filename } = await getKnowledgeVersionOriginal(db, actor, id);
    // Operator-uploaded filename, in any script: the suite's header (an ASCII
    // fallback plus the exact name as RFC 5987 filename*).
    return new Response(new Uint8Array(original), {
      headers: {
        "content-type": mediaType,
        "content-disposition": contentDisposition(filename),
        // Uploaded bytes served from the app origin: never sniff the type.
        "x-content-type-options": "nosniff",
        // A version id's bytes never change.
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  });
}
