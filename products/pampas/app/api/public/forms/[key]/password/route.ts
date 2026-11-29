import { NextResponse } from "next/server";
import { loadPublished } from "@/lib/forms/service";
import { verifyPassword } from "@codefox/shared/auth/password.ts";
import { mintPasswordProof, PASSWORD_PROOF_TTL_MS } from "@/lib/responses/password-gate";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { jsonError, rateLimitedResponse, clientIp } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const pub = await loadPublished(key);
  const o = checkOrigin(req, pub?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const pub = await loadPublished(key);
  const o = checkOrigin(req, pub?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("password", clientIp(req), { max: 10, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const body = await readJson<{ password?: unknown }>(req, 10_000);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  if (!pub) return jsonError("form_not_found", 404, {}, h);
  const hash = pub.form.passwordHash;
  if (!hash) return jsonError("not_password_protected", 400, {}, h);
  // Trim to mirror the set side (actions.ts trims before hashing) — without
  // this symmetry a password pasted with a trailing space could never verify.
  const password = typeof body.value.password === "string" ? body.value.password.trim() : "";
  // argon2 verification is inherently slow — no extra failure delay needed on top.
  if (!(await verifyPassword(hash, password))) return jsonError("password_incorrect", 403, {}, h);
  const now = Date.now();
  return NextResponse.json(
    { pw: mintPasswordProof(pub.form.id, hash, now), expiresAt: new Date(now + PASSWORD_PROOF_TTL_MS).toISOString() },
    { headers: h },
  );
}
