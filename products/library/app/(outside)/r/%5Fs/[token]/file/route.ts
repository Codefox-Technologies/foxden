import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { notFound } from "@/lib/files/http";
import { serveBlob } from "@/lib/files/serve";
import { blobStore } from "@/lib/files/store";
import { VISIT_COOKIE } from "@/lib/outsiders/session";
import { visitLink } from "@/lib/shares/visit";

/** GET /r/_s/<token>/file[?download=1]: the shared file version's bytes, once the link's steps are passed. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const visit = await visitLink(getDb(), (await params).token, (await cookies()).get(VISIT_COOKIE)?.value);
  if (visit.step !== "open" || visit.delivery.page.kind !== "file" || !visit.delivery.version.blob) return notFound();
  const { version, page } = visit.delivery;
  const download = new URL(request.url).searchParams.get("download") === "1";
  return serveBlob(blobStore(), { ...version.blob!, fileName: version.fileName ?? page.title }, request, { download });
}
