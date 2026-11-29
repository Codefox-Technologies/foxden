import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { resolveImageForEmail, storedPhoto } from "@/lib/people-images";

export const dynamic = "force-dynamic";

/**
 * Image proxy for teammate/attendee photos.
 *
 * The client renders `<img src="/api/people/image?email=…">`; we resolve the
 * cascade server-side (users → people_images → gravatar → 404) and 302 to the
 * actual URL. Two reasons for the proxy over embedding raw URLs in JSON:
 *
 *   1. Org isolation. Cache lookups filter by `ctx.orgId`, so a signed-in user
 *      can never surface a photo we stored under someone else's tenant.
 *   2. Cascade is server-only. Gravatar HEAD probes + DB lookups don't belong
 *      in the browser bundle.
 *
 * We never log the email verbatim — only ctx.orgId and the first 8 chars of
 * the md5 hash, which is enough to correlate a report without leaking the
 * address to log aggregators.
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
    // 404 — the client's <img onError> switches to initials. Cache the miss
    // briefly so we don't hammer the resolver on every render.
    // `private` is critical: the miss/hit depends on the caller's org, so
    // shared caches (Cloudflare / Vercel edge / corporate proxy) MUST NOT
    // reuse one org's response for another org's request.
    return new NextResponse(null, {
      status: 404,
      headers: { "Cache-Control": "private, max-age=300" },
    });
  }

  // A Microsoft directory photo is stored, not linked (Graph hands over the
  // bytes): served from here, decoded and re-checked, never redirected to.
  if (resolved.source === "microsoft_directory") {
    const photo = storedPhoto(resolved.url);
    if (!photo) return new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, max-age=300" } });
    return new NextResponse(new Uint8Array(photo.bytes), {
      status: 200,
      headers: {
        "Content-Type": photo.type,
        "Content-Length": String(photo.bytes.length),
        // `private`, as below: the photo is this org's cache row.
        "Cache-Control": "private, max-age=3600",
      },
    });
  }

  return NextResponse.redirect(resolved.url, {
    status: 302,
    // `private` — the resolved URL is org-scoped (users.image and
    // people_images are filtered by ctx.orgId). Public cache would leak org
    // A's photo URL to org B's user requesting the same email.
    headers: { "Cache-Control": "private, max-age=3600" },
  });
}
