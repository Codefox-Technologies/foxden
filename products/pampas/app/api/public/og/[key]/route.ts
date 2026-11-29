import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadPublished } from "@/lib/forms/service";
import { ogImageKey, storeFormOgImage } from "@/lib/og/store";
import { getObject } from "@/lib/storage";

export const dynamic = "force-dynamic";

const genericImage = readFile(join(process.cwd(), "app/assets/og-generic.png"));
const headers = {
  "cache-control": "public, max-age=3600",
  "content-type": "image/png",
};

function png(image: Buffer): Response {
  return new Response(new Uint8Array(image), { status: 200, headers });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ key: string }> },
): Promise<Response> {
  const { key } = await params;
  const pub = await loadPublished(key);
  const eligible = pub?.form.status === "published"
    && pub.form.passwordHash === null
    && pub.form.settings.ogImage !== false;

  if (eligible && pub) {
    const image = await getObject(ogImageKey(pub.form.id)).catch(() => null);
    if (image) return png(image);
    // Published before this image generation (or its render failed at publish): draw it now, once.
    const drawn = await storeFormOgImage(pub.form.id, pub.form, pub.version.definition, { replace: false }).catch(() => null);
    if (drawn) return png(drawn);
  }

  // Every ineligible and unknown key takes this exact response path: same
  // status, headers, and committed bytes, with no form-existence oracle.
  return png(await genericImage);
}
