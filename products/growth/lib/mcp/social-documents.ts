import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { DOCUMENT_INTAKE_REFUSE, uploadDocumentBytes, uploadDocumentFromUrl } from "@/lib/social/document-intake";
import { DOCUMENT_MAX_PAGES, DOCUMENT_NAME_MAX } from "@/lib/social/document-limits";
import type { DocumentView } from "@/lib/social/documents";
import { ADD, answer, refuse, type Tool } from "./kit";

/**
 * It goes nowhere until a person releases a post carrying it, so anyone who can use Growth, an assistant included,
 * uploads one.
 */

export const documentOut = (d: DocumentView) => ({
  document_id: d.id,
  name: d.name,
  pages: d.pages,
  bytes: d.bytes,
  sha256: d.sha256,
  file: `${env().BASE_URL}/api/social/documents/${d.id}/file`,
});

const uploadDocumentTool: Tool = {
  def: {
    name: "upload_document",
    title: "Upload a PDF for a post",
    description:
      "Add a PDF to put on a post, which LinkedIn shows as a swipeable document. As the composer's Add a PDF does, for " +
      "create_post or update_post (document_id): its bytes as content_base64 or a foxden-file:<id> handle, or a public " +
      "https url whose answer is application/pdf and says its length, no redirect followed. It is read for what it is " +
      `from its bytes: a PDF, without a password, up to 100 MB and ${DOCUMENT_MAX_PAGES} pages; anything else is refused ` +
      "with what to do. Returns the document with its page count. A kept file never changes: another upload is another document.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: DOCUMENT_NAME_MAX, description: `Optional: the file's name in ${HEAD.name}; the file's own name otherwise` },
        content_base64: { type: "string", description: "The PDF's bytes as base64, or a foxden-file:<id> handle (or give url)" },
        url: { type: "string", description: "Or: the PDF's own public https address (Content-Type application/pdf)" },
      },
    },
    annotations: { ...ADD, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const b64 = strArg(args.content_base64);
    const url = strArg(args.url);
    if (b64 && url) return refuse(DOCUMENT_INTAKE_REFUSE.oneWay);
    const db = getDb();
    const name = strArg(args.name);
    const done = url ? await uploadDocumentFromUrl(db, ctx.user, { url, name }) : b64 ? await uploadDocumentBytes(db, ctx.user, { name: name || "Document", base64: b64 }) : { error: `${DOCUMENT_INTAKE_REFUSE.base64} Or give its url.` };
    if (isRefused(done)) return refuse(done.error);
    return answer({ document: documentOut(done) });
  },
};

export const documentTools: readonly Tool[] = [uploadDocumentTool];
