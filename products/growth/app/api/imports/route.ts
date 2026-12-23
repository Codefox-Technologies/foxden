import { createImportDraft } from "@/lib/audience/imports";
import { IMPORT_LIMITS, readUploads } from "@/lib/audience/lists";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { readCappedForm } from "@/lib/public/body";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const form = await readCappedForm(req, IMPORT_LIMITS.bytes + 1024 * 1024);
  if (!form) {
    return Response.json({ error: `An import takes at most ${IMPORT_LIMITS.bytes / (1024 * 1024)} MB of files: split the list.` }, { status: 413 });
  }
  if (!form.has("files")) return Response.json({ error: "Choose a CSV file, or Mailchimp's export." }, { status: 400 });
  const files = await Promise.all(
    form
      .getAll("files")
      .filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f)
      .map(async (f) => ({ name: f.name || "list.csv", bytes: new Uint8Array(await f.arrayBuffer()) })),
  );
  const read = readUploads(files);
  if ("error" in read) return Response.json(read, { status: 400 });
  return Response.json(await createImportDraft(getDb(), user, read), { status: 201 });
}
