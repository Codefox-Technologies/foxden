import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { readCapped } from "@/lib/public/body";
import { DOCUMENT_MAX_BYTES, DOCUMENT_REFUSE } from "@/lib/social/document-limits";
import { keepDocument } from "@/lib/social/documents";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Left out of the proxy (`proxy.ts`), which would otherwise buffer no more than 10 MB of the file. */
export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const bytes = await readCapped(req, DOCUMENT_MAX_BYTES);
  if (!bytes) return Response.json({ error: DOCUMENT_REFUSE.size }, { status: 413 });
  const done = await keepDocument(getDb(), user, { name: new URL(req.url).searchParams.get("name") ?? "", bytes });
  if ("error" in done) return Response.json(done, { status: 400 });
  return Response.json({ document: done }, { status: 201 });
}
