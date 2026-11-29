import { NextResponse } from "next/server";
import { loadPublished } from "@/lib/forms/service";
import { publicFormPayload } from "@/lib/forms/public-payload";
import { verifyPasswordProof } from "@/lib/responses/password-gate";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { jsonError } from "@/lib/http";
export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const pub = await loadPublished(key);
  const o = checkOrigin(req, pub?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const pub = await loadPublished(key);
  const origin = req.headers.get("origin");
  const o = checkOrigin(req, pub?.form.allowedOrigins ?? []);
  // GET is open (no origin required): an allowed origin is echoed, anything
  // else falls back to a wildcard so the public definition stays fetchable
  // from any respondent-facing page. Either way the response varies on Origin.
  const corsOrigin = !origin ? null : o.ok ? origin : "*";
  const headers: Record<string, string> = { ...corsHeaders(corsOrigin), vary: "origin" };
  if (!pub) return jsonError("form_not_found", 404, {}, headers);
  const gated = pub.form.passwordHash !== null;
  if (gated) {
    // No definition and no closed state on the 401 — nothing about the form leaks past the gate.
    const proof = req.headers.get("x-pampas-pw") ?? undefined;
    if (!verifyPasswordProof(proof, pub.form.id, pub.form.passwordHash)) return jsonError("password_required", 401, {}, headers);
    headers["cache-control"] = "private, max-age=0"; // never public-cache a gated definition
  } else {
    headers["cache-control"] = "public, max-age=60";
  }
  // honeypot + captcha ride the same (possibly gated) payload — never the bare 401 above
  return NextResponse.json(await publicFormPayload(pub), { headers });
}
