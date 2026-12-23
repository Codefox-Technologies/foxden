import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { resolveVtoken } from "@/lib/documents/queries";
import { contentDisposition } from "@codefox/shared/files/serve";
import { latestRevision, recordAccess, vtokenRateLimited } from "@/lib/seal/verify";
import { PUBLIC_ARTIFACT_REFUSAL, playgroundOn } from "@/lib/playground";
import { getObject } from "@/lib/storage";

/**
 * The vtoken is the entitlement, and tombstoned documents still download. Always the latest revision (each is
 * a strict byte extension of the last).
 * Not on the playground: a public address would let a stranger publish any PDF from our domain. The owner
 * downloads it signed in.
 */
export async function GET(req: Request, ctx: { params: Promise<{ vtoken: string }> }) {
  if (playgroundOn()) return Response.json({ error: PUBLIC_ARTIFACT_REFUSAL }, { status: 404 });
  const { vtoken } = await ctx.params;
  const meta = extractMeta(req);
  if (vtokenRateLimited(meta.ip))
    return Response.json({ error: "Too many requests" }, { status: 429 });
  const doc = await resolveVtoken(db, vtoken);
  if (!doc) return Response.json({ error: "Not found" }, { status: 404 });
  const rev = await latestRevision(db, doc.id);
  if (!rev) return Response.json({ error: "Not found" }, { status: 404 }); // seal still committing
  await recordAccess(db, doc.id, "downloaded", meta);
  const bytes = await getObject(rev.fileKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(bytes.length),
      "content-disposition": contentDisposition(`${doc.title} (signed).pdf`),
      "cache-control": "no-store",
    },
  });
}
