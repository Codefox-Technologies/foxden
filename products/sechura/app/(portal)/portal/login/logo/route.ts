import { logoByHash } from "@/lib/portal/auth/page";

export const dynamic = "force-dynamic";

/**
 * Public, because the sign-in page shows it; immutable, because a new logo is a new hash. Served only as the
 * type its bytes were recognised as at upload, with nosniff and a CSP that lets it run nothing.
 */
export async function GET(req: Request) {
  const h = new URL(req.url).searchParams.get("h") ?? "";
  const logo = await logoByHash(h);
  if (!logo) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(logo.bytes), {
    headers: {
      "content-type": logo.type, "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
