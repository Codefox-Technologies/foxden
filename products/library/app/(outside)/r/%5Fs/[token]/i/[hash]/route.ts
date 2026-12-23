import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { notFound } from "@/lib/files/http";
import { serveBlob } from "@/lib/files/serve";
import { blobStore, HASH } from "@/lib/files/store";
import { deliveredBlob } from "@/lib/outsiders/deliver";
import { VISIT_COOKIE } from "@/lib/outsiders/session";
import { visitLink } from "@/lib/shares/visit";

/**
 * An image the shared version shows, once the link's steps are passed. Any other hash is 404, an image
 * only another version shows included.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ token: string; hash: string }> }): Promise<Response> {
  const { token, hash } = await params;
  if (!HASH.test(hash)) return notFound();
  const visit = await visitLink(getDb(), token, (await cookies()).get(VISIT_COOKIE)?.value);
  if (visit.step !== "open" || visit.delivery.page.kind !== "doc") return notFound();
  const blob = await deliveredBlob(getDb(), visit.delivery, hash);
  if (!blob) return notFound();
  return serveBlob(blobStore(), { ...blob, fileName: hash }, request);
}
