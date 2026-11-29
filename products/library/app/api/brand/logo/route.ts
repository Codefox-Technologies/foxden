import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { crossOrigin, unauthorized } from "@/lib/files/http";
import { bodyOf } from "@/lib/files/serve";
import { brandLogo, BrandRefusal, logoMaxBytes, setBrandLogo } from "@/lib/render/brand";

/**
 * The organisation's logo (Settings, Brand; lib/render/brand.ts).
 *   GET     the logo, to a member of the organisation; 404 when it has none
 *   POST    an admin's new logo, the body its bytes (a PNG, JPEG or WebP up to LIBRARY_BRAND_LOGO_KB)
 *   DELETE  an admin removes it
 * A route rather than a server action, so a logo as large as the operator allows is not cut short at an
 * action's own body limit.
 */
export const runtime = "nodejs";

const refusal = (err: unknown) => {
  if (err instanceof BrandRefusal) return Response.json({ error: "refused", message: err.message }, { status: err.message.startsWith("Only a manager") ? 403 : 400 });
  throw err;
};

export async function GET(): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  const logo = await brandLogo(getDb(), user.organisationId);
  if (!logo) return Response.json({ error: "not-found", message: "This organisation has no logo." }, { status: 404 });
  return new Response(new Uint8Array(logo.bytes), {
    headers: { "Content-Type": logo.type, "Cache-Control": "private, no-cache", ETag: `"${logo.sha256}"`, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" },
  });
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  const max = logoMaxBytes();
  if (Number(request.headers.get("content-length") ?? 0) > max) return Response.json({ error: "too-large", message: `A logo is at most ${env().LIBRARY_BRAND_LOGO_KB} KB.` }, { status: 413 });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of bodyOf(request)) {
    size += chunk.length;
    if (size > max) return Response.json({ error: "too-large", message: `A logo is at most ${env().LIBRARY_BRAND_LOGO_KB} KB.` }, { status: 413 });
    chunks.push(Buffer.from(chunk));
  }
  try {
    await setBrandLogo(getDb(), viewerOf(user), Buffer.concat(chunks));
  } catch (err) {
    return refusal(err);
  }
  return Response.json({ ok: true });
}

export async function DELETE(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  try {
    await setBrandLogo(getDb(), viewerOf(user), null);
  } catch (err) {
    return refusal(err);
  }
  return Response.json({ ok: true });
}
