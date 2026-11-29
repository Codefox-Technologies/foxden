import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { getObject } from "@/lib/storage";

/**
 * `GET /api/brand/logo`: the organisation's logo, public by design. It is
 * what a signer's browser and a recipient's mail client load, and neither is
 * signed in. It serves only the one object an admin saved (validated PNG or
 * JPEG, see lib/branding/image.ts), never a key taken from the request, with
 * a fixed type, `nosniff`, and a CSP that forbids anything but the image.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const [row] = await db
    .select({ key: instanceSettings.brandLogoKey, type: instanceSettings.brandLogoType })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, "default"));
  if (!row?.key || !row.type) return new Response(null, { status: 404 });
  let bytes: Buffer;
  try {
    bytes = await getObject(row.key);
  } catch {
    return new Response(null, { status: 404 });
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": row.type,
      "content-length": String(bytes.length),
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
      // The page URL carries ?v=<hash>, so a changed logo is a new URL.
      "cache-control": "public, max-age=3600",
    },
  });
}
