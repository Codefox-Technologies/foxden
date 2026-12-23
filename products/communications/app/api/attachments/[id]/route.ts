import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { getDatabase } from "@/lib/db/client";
import { getStaffAttachment } from "@/lib/domain/staff";
import { requireStaff } from "@/lib/http/auth";
import { routeResponse } from "@/lib/http/response";
import { attachmentGetInputSchema } from "@/lib/http/schemas";
import { getObjectStream } from "@/lib/storage";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = attachmentGetInputSchema.parse(await context.params);
    const attachment = await getStaffAttachment(db, actor, id);
    return new Response(getObjectStream(attachment.storageKey), {
      headers: {
        "content-type": attachment.contentType,
        // Uploaded bytes served from the app origin: pin the declared type and
        // show inline so a crafted upload can't be sniffed into something
        // executable.
        "x-content-type-options": "nosniff",
        // A file that came by email is anybody's file: only an image is ever shown, everything else is saved.
        "content-disposition": attachment.contentType.startsWith("image/") ? "inline" : contentDisposition(attachment.filename ?? "file"),
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  });
}
