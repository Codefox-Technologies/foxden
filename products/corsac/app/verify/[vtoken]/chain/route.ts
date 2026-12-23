import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { resolveVtoken } from "@/lib/documents/queries";
import { buildChainExport, recordAccess, vtokenRateLimited } from "@/lib/seal/verify";

/**
 * The vtoken is the entitlement. Tombstoned documents still export: counterparty access survives sender
 * deletion.
 * PRIVACY, deliberate: canonicalBytes include each signer's IP and user agent, because they are part of the
 * hashed evidence. Do not gate this behind a key or strip the fields: either breaks the promise that the chain
 * re-verifies with no access to our systems, and stripping changes the hash of every sealed document. Every
 * export is rate-limited and access-logged.
 */
export async function GET(req: Request, ctx: { params: Promise<{ vtoken: string }> }) {
  const { vtoken } = await ctx.params;
  const meta = extractMeta(req);
  if (vtokenRateLimited(meta.ip))
    return Response.json({ error: "Too many requests" }, { status: 429 });
  const doc = await resolveVtoken(db, vtoken);
  if (!doc) return Response.json({ error: "Not found" }, { status: 404 });
  await recordAccess(db, doc.id, "downloaded", meta);
  const chain = await buildChainExport(db, doc.id);
  return Response.json(chain, {
    headers: {
      "content-disposition": `attachment; filename="${doc.id}-evidence-chain.json"`,
      "cache-control": "no-store",
    },
  });
}
