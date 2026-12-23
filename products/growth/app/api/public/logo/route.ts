import { heldLogo } from "@/lib/pages/logo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * What Growth holds of Admin's logo, never fetched while a visitor waits. `nosniff`, its own type and a policy
 * that runs nothing keep a browser from reading it as anything but a picture. `?v=` is its hash, so that answer
 * can be kept.
 */
export async function GET(req: Request): Promise<Response> {
  const logo = heldLogo();
  if (!logo) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  const pinned = new URL(req.url).searchParams.get("v") === logo.tag;
  return new Response(new Uint8Array(logo.bytes), {
    status: 200,
    headers: {
      "content-type": logo.type,
      "cache-control": pinned ? "public, max-age=31536000, immutable" : "public, max-age=300",
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
