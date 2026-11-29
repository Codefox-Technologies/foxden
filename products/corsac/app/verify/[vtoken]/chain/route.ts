import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { resolveVtoken } from "@/lib/documents/queries";
import { buildChainExport, recordAccess, vtokenRateLimited } from "@/lib/seal/verify";

/**
 * Machine-verifiable evidence export for a verification token (spec §7).
 * No auth — the vtoken IS the entitlement (it lives on the certificate).
 * Tombstoned documents still export: counterparty access survives sender
 * deletion (§10).
 *
 * PRIVACY, deliberate: the exported canonicalBytes include each signer's IP and
 * user-agent, because they are part of the hash-covered evidence. This is NOT
 * gated behind an API key and the fields are NOT stripped — either change would
 * break the product's core promise that the chain "re-verifies with no access
 * to our systems" (gating removes the access; stripping changes the hash of
 * every already-sealed document). Signer IP/UA in a completion record is the
 * e-signature norm (DocuSign's certificate prints it). The exposure is bounded
 * by the vtoken, which only travels with the executed document, and every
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
