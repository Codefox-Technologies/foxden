import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { files, responses } from "@/lib/db/schema";
import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { servable, verifyFileSig } from "@/lib/files/signed-url";
import { getObjectStream } from "@/lib/storage";
import { jsonError } from "@/lib/http";
export const dynamic = "force-dynamic";

const INLINE_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** Uniform 404 for EVERY failure — bad sig, expired, unknown/malformed id, purged, retention passed, scan pending/infected. One body, no oracle. */
const notFound = () => jsonError("file_not_found", 404);

// Capability URL: the sig IS the authorization, so no Origin check — browsers
// fetching via <img>/<a> navigation can't send one.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(req.url);
  if (!verifyFileSig(id, url.searchParams.get("exp"), url.searchParams.get("sig"))) return notFound();
  // Tombstoned response (deletedAt set) → same uniform 404: a deleted
  // response's files go dark for the grace window; restore brings them back.
  const [row] = await db
    .select({ file: files, responseDeletedAt: responses.deletedAt })
    .from(files)
    .innerJoin(responses, eq(responses.id, files.responseId))
    .where(eq(files.id, id))
    .limit(1);
  if (!row || row.responseDeletedAt !== null) return notFound();
  const file = row.file;
  if (!servable(file)) return notFound();
  // Inline only what our pipeline vouches for: re-encoded images (processedAt
  // set — nothing the device wrote survives) and PDFs (sandboxed by the CSP).
  const inline =
    (file.processedAt !== null && file.sniffedMime !== null && INLINE_IMAGE_MIMES.has(file.sniffedMime)) ||
    file.sniffedMime === "application/pdf";
  return new Response(getObjectStream(file.storageKey), {
    headers: {
      "content-type": (file.sniffedMime ?? file.declaredMime) || "application/octet-stream",
      "content-length": String(file.size),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "referrer-policy": "no-referrer",
      "cache-control": "private, max-age=0",
      "content-disposition": contentDisposition(file.name, inline ? "inline" : "attachment"),
    },
  });
}
