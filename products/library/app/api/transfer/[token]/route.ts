import { serveFolder } from "@/lib/artifacts/download";
import { getDb } from "@/lib/db/client";
import { notFound, refused } from "@/lib/files/http";
import { bodyOf, serveBlob } from "@/lib/files/serve";
import { blobStore } from "@/lib/files/store";
import { downloadByLink, uploadByLink } from "@/lib/files/transfer";

/**
 * /api/transfer/<token>: a single-use link (lib/files/transfer.ts), the way a file over 10 MB travels
 * to and from an MCP client (§12). GET downloads the version it names, once (an interactive page's as its
 * folder, zipped); PUT uploads the next version of its page, once. The token is the credential, so no
 * session is read; an unknown, used or expired token, and one whose person lost the page, is a 404.
 */
export const runtime = "nodejs";

type Params = { params: Promise<{ token: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const blob = await downloadByLink(getDb(), (await params).token);
  if (!blob) return notFound();
  if ("folder" in blob) return serveFolder(blobStore(), blob.folder);
  // One use is one request, so the whole file, as an attachment: a resumed transfer asks for a new link.
  const whole = new Request(request.url, { headers: {} });
  return serveBlob(blobStore(), blob, whole, { download: true });
}

export async function PUT(request: Request, { params }: Params): Promise<Response> {
  const result = await uploadByLink(getDb(), (await params).token, bodyOf(request));
  if (!result) return notFound();
  if (!result.ok) return refused(result);
  // Bytes the latest version holds already make no version: that one is answered, and says so.
  return Response.json({ pageId: result.pageId, version: result.version, ...("unchanged" in result && result.unchanged ? { unchanged: true } : {}) }, { status: 201 });
}
