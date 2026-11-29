import { features } from "@/config/env";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { versionDownload } from "@/modules/client-record/documents";
import { RecordError } from "@/modules/client-record/errors";
import { documentStore } from "@/modules/client-record/store";
import { attachmentDisposition, servedType } from "../../shape";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One answer for every refusal, so a confidential document is not told apart from one that does not exist. */
const notFound = () =>
  new Response("Not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" } });

/**
 * `GET /api/client-documents/[versionId]/file`: one version of a document, as
 * a download. Always an attachment, never inline: a stored HTML
 * or SVG file opened in the page would run as Fennec (the stored-XSS case
 * Pulse recorded), so the disposition, nosniff and a sandboxing CSP all say
 * so. The card links it, so a signed-out visitor gets the sign-in page
 * (`requireUser`), which brings them back. The service decides who may read
 * it, the confidential setting included; a refusal is a bare 404.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ versionId: string }> }): Promise<Response> {
  const user = await requireUser();
  if (!features.module("documents")) return notFound();
  const { versionId } = await ctx.params;

  let file: Awaited<ReturnType<typeof versionDownload>>;
  try {
    file = await versionDownload(db, { userId: user.id, role: user.role }, versionId);
  } catch (err) {
    if (err instanceof RecordError) return notFound();
    throw err;
  }

  const headers: Record<string, string> = {
    "content-type": servedType(file.contentType),
    "content-disposition": attachmentDisposition(file.fileName),
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
    "content-security-policy": "default-src 'none'; sandbox",
  };
  if (file.storeKey) {
    const size = await documentStore.objectSize(file.storeKey);
    if (size === null) return notFound();
    return new Response(documentStore.getObjectStream(file.storeKey), { headers: { ...headers, "content-length": String(size) } });
  }
  const bytes = file.bytes ?? Buffer.alloc(0);
  return new Response(new Uint8Array(bytes), { headers: { ...headers, "content-length": String(bytes.length) } });
}
