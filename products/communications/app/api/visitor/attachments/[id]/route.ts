import { getDatabase } from "@/lib/db/client";
import { getVisitorAttachment } from "@/lib/domain/visitor";
import { requireVisitor } from "@/lib/http/auth";
import { routeResponse } from "@/lib/http/response";
import { attachmentGetInputSchema, searchParams, visitorConversationInputSchema } from "@/lib/http/schemas";
import { getObjectStream } from "@/lib/storage";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const { id } = attachmentGetInputSchema.parse(await context.params);
    const { inbox } = visitorConversationInputSchema.pick({ inbox: true }).parse(searchParams(request));
    const db = getDatabase();
    const session = await requireVisitor(request, inbox, db);
    const attachment = await getVisitorAttachment(db, session.token, id);
    return new Response(getObjectStream(attachment.storageKey), {
      headers: {
        "content-type": attachment.contentType,
        // Visitor-uploaded bytes served from the app origin: pin the declared
        // type and show inline so a crafted upload can't be sniffed into
        // something executable.
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
        // Write-once storage: the same id never resolves to different bytes.
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  });
}
