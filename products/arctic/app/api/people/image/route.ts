import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { resolveImageForEmail, storedPhoto } from "@/lib/people-images";

export const dynamic = "force-dynamic";

/**
 * A proxy, so that cache lookups are filtered by `ctx.orgId` and a photo stored under another tenant never
 * shows. Never log the email: only the org id and the first 8 characters of its md5.
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const raw = new URL(req.url).searchParams.get("email");
  const email = raw?.trim().toLowerCase();
  if (!email || !email.includes("@")) {
    return NextResponse.json({ error: "email query param required" }, { status: 400 });
  }

  let resolved: Awaited<ReturnType<typeof resolveImageForEmail>> = null;
  try {
    resolved = await resolveImageForEmail(ctx.orgId, email);
  } catch (err) {
    const hint = createHash("md5").update(email).digest("hex").slice(0, 8);
    console.error(
      `[people-image] resolve failed for org=${ctx.orgId} email#=${hint}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return new NextResponse(null, { status: 502 });
  }

  if (!resolved) {
    // 204, not 404: the client's `onError` falls back to initials either way, without a failed request in the
    // console. `private` because the answer depends on the caller's org: a shared cache must not reuse it for
    // another org.
    return new NextResponse(null, {
      status: 204,
      headers: { "Cache-Control": "private, max-age=300" },
    });
  }

  // A Microsoft directory photo is stored bytes: served from here, decoded and re-checked, never redirected to.
  if (resolved.source === "microsoft_directory") {
    const photo = storedPhoto(resolved.url);
    if (!photo) return new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, max-age=300" } });
    return new NextResponse(new Uint8Array(photo.bytes), {
      status: 200,
      headers: {
        "Content-Type": photo.type,
        "Content-Length": String(photo.bytes.length),
        "Cache-Control": "private, max-age=3600",
      },
    });
  }

  return NextResponse.redirect(resolved.url, {
    status: 302,
    // `private`: the URL is this org's, and a shared cache would leak it to another org. Admin's address changes
    // with the photo, so it is kept for minutes only.
    headers: { "Cache-Control": `private, max-age=${resolved.source === "admin" ? 300 : 3600}` },
  });
}
