import { getDb } from "@/lib/db/client";
import { readImage } from "@/lib/design/images";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * No session, from anywhere. The name is random and never reused, so the answer is cached for good. The type is
 * the one Growth wrote, never sniffed, and the sandbox runs nothing even if opened as a page; another site may
 * embed it on purpose.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params;
  const image = await readImage(getDb(), name);
  if (!image) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  return new Response(new Uint8Array(image.bytes), {
    headers: {
      "content-type": image.mime,
      "content-length": String(image.bytes.length),
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      // next.config writes the same policy for this path, after the suite's baseline.
      "content-security-policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
      "cross-origin-resource-policy": "cross-origin",
    },
  });
}
