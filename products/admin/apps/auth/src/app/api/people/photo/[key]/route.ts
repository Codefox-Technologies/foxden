import { db } from "@/db/client";
import { getPhotoByKey } from "@/modules/profile/service";

/**
 * A person's profile photo, drawn by every connected product beside their name.
 *
 * Public by its address, like the company logo: a product's page draws it as a plain `<img>`, and the browser
 * holds no Admin session on a product's origin. What protects it is the key, which is random (32 bytes), never
 * derived from an id, handed only to the products the person is granted (`/api/feed/people`), and replaced with
 * every new photo, so an old address stops working the moment a photo is changed or removed. A suspended person's
 * photo is not served at all.
 *
 * Only what `savePhoto` accepted is ever served: PNG, JPEG or WebP by the file's own first bytes, 256 KB at most.
 * `nosniff`, the stored type and the sandbox policy stop a browser reading it as anything else.
 */
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const photo = await getPhotoByKey(db, key);
  if (!photo) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });

  const etag = `"${photo.sha256}"`;
  const headers = {
    "content-type": photo.type,
    // The key changes with the photo, so a copy may be kept; `private` keeps it out of shared caches, so a removed
    // photo is not served on by a proxy.
    "cache-control": "private, max-age=86400",
    etag,
    "x-content-type-options": "nosniff",
    "content-disposition": "inline",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "cross-origin",
    "referrer-policy": "no-referrer",
  };
  if (_request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(photo.bytes), { status: 200, headers });
}
