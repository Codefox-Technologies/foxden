import { readAsset } from "@/lib/forms/assets";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

/** A builder-uploaded theme or cover image. The name is random and never rewritten, so it caches forever. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ formId: string; name: string }> },
) {
  const { formId, name } = await params;
  const asset = await readAsset(formId, name);
  if (!asset) return jsonError("file_not_found", 404);
  return new Response(new Uint8Array(asset.bytes), {
    headers: {
      "content-type": asset.mime,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
    },
  });
}
