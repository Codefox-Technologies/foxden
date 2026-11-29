import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { resolveVtoken } from "@/lib/documents/queries";
import {
  attachmentDisposition,
  latestRevision,
  recordAccess,
  vtokenRateLimited,
} from "@/lib/seal/verify";
import { PUBLIC_ARTIFACT_REFUSAL, playgroundOn } from "@/lib/playground";
import { getObject } from "@/lib/storage";

/**
 * The sealed artifact for a verification token — always the LATEST
 * revision (the timestamped one when it exists; each revision is a strict
 * byte extension of the last). No auth: the vtoken is the entitlement,
 * and tombstoned documents still download (§10).
 *
 * Not on the playground (lib/playground.ts): an address anybody holding the
 * token can open would let a stranger publish any PDF from our domain, so it
 * serves nothing there, whatever token was minted. The owner downloads the
 * same bytes from /api/documents/<id>/artifact, signed in; verification (the
 * page, the certificate and the chain) is unchanged.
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
      "content-disposition": attachmentDisposition(`${doc.title} (signed).pdf`),
      "cache-control": "no-store",
    },
  });
}
