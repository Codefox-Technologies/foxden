import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { readCapped } from "@/lib/public/body";
import { FILE_MIME, fileStream, guideFileOf } from "@/lib/guides/files";
import { currentFile, getGuide, setGuideFile } from "@/lib/guides/guides";
import { fileWords, GUIDE_FILE_REFUSE, GUIDE_LIMITS, GUIDE_REFUSE } from "@/lib/guides/words";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * A session only. The file is always served as an attachment that runs nothing, and never named by where it is
 * stored.
 */

const ID = /^gde_[0-9A-Za-z]{16}$/;
const FILE_ID = /^gdf_[0-9A-Za-z]{16}$/;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  if (!ID.test(id)) return Response.json({ error: GUIDE_REFUSE.notFound }, { status: 404 });
  const db = getDb();
  const guide = await getGuide(db, id);
  if (!guide) return Response.json({ error: GUIDE_REFUSE.notFound }, { status: 404 });
  const which = new URL(req.url).searchParams.get("file");
  const file = which ? (FILE_ID.test(which) ? await guideFileOf(db, id, which) : null) : await currentFile(db, guide);
  if (!file) return Response.json({ error: "This guide has no such file." }, { status: 404 });
  return new Response(fileStream(file), {
    headers: {
      "content-type": FILE_MIME[file.type],
      "content-length": String(file.bytes),
      "content-disposition": contentDisposition(file.name),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "cache-control": "private, no-store",
    },
  });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  if (!ID.test(id)) return Response.json({ error: GUIDE_REFUSE.notFound }, { status: 404 });
  // Read no further than a guide's limit and the form's own parts, whatever length was claimed.
  const bytes = await readCapped(req, GUIDE_LIMITS.bytes + 1024 * 1024);
  if (!bytes) return Response.json({ error: GUIDE_FILE_REFUSE.tooLarge }, { status: 413 });
  const form = await new Request(req.url, { method: "POST", headers: { "content-type": req.headers.get("content-type") ?? "" }, body: bytes }).formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file !== "object" || !("arrayBuffer" in file)) return Response.json({ error: "Choose the guide's file to upload." }, { status: 400 });
  const done = await setGuideFile(getDb(), user, id, { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name }, { via: "screen" });
  if ("error" in done) return Response.json(done, { status: 400 });
  const f = done.file;
  return Response.json({ file: { id: f.id, name: f.name, type: f.type, bytes: f.bytes, size: fileWords(f.type, f.bytes), number: f.number }, current: done.waiting === null }, { status: 201 });
}
