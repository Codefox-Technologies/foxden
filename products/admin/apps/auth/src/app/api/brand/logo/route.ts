import { db } from "@/db/client";
import { getHomeLogo } from "@/modules/brand/service";

/**
 * The company's logo, public on purpose: it is drawn in emails, which a mail client fetches with no session and
 * no signature, and on printed pages a product builds. It is a logo, shown to everybody the company writes to.
 *
 * Only what `saveOrgBrand` accepted is ever served: PNG, JPEG or WebP by the file's own first bytes, 256 KB at
 * most. `nosniff` and the stored type stop a browser reading it as anything else, and the policy stops it doing
 * anything if one did.
 *
 * `?v=` is the start of the image's hash (`logoUrl`), so the address changes when the image does and a copy
 * fetched with one can be kept. Without it the answer is short-lived.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const logo = await getHomeLogo(db);
  if (!logo) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });

  const etag = `"${logo.sha256}"`;
  const pinned = new URL(request.url).searchParams.get("v") === logo.sha256.slice(0, 16);
  const headers = {
    "content-type": logo.type,
    "cache-control": pinned ? "public, max-age=31536000, immutable" : "public, max-age=300",
    etag,
    "x-content-type-options": "nosniff",
    "content-disposition": "inline",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "cross-origin",
  };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(logo.bytes), { status: 200, headers });
}
