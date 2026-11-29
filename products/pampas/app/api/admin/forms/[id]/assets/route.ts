import { eq } from "drizzle-orm";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { MAX_ASSET_BYTES, recordAsset, storeAsset } from "@/lib/forms/assets";
import { jsonError } from "@/lib/http";

const STATUS = { asset_too_large: 413, asset_type_unsupported: 415, asset_unreadable: 422 } as const;

/** One theme or cover image for this form's builder: multipart `file`, answered with the same-origin path to store. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return jsonError("bad_origin", 403);
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  // ponytail: Content-Length gate only; a chunked body is parsed before its size is known (signed-in users only).
  if (Number(req.headers.get("content-length") ?? 0) > MAX_ASSET_BYTES + 64 * 1024) {
    return jsonError("asset_too_large", 413);
  }
  let file: FormDataEntryValue | null;
  try {
    file = (await req.formData()).get("file");
  } catch {
    return jsonError("invalid_body", 400);
  }
  if (!(file instanceof File)) return jsonError("invalid_body", 400);
  if (file.size > MAX_ASSET_BYTES) return jsonError("asset_too_large", 413);

  const { id } = await ctx.params;
  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return jsonError("not_found", 404);

  const stored = await storeAsset(form.id, new Uint8Array(await file.arrayBuffer()));
  if (!stored.ok) return jsonError(stored.code, STATUS[stored.code]);
  await recordAsset(form.id, stored.key); // so the retention sweep can remove it once nothing uses it
  // Relative: served on the admin and forms hosts alike, so it holds on an http install;
  // the public payload names the forms origin for embeds (lib/forms/public-payload.ts).
  return Response.json({ url: stored.path }, { status: 201 });
}
