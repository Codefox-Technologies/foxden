import { NextResponse } from "next/server";
import { HANDOFF_STATUS, resolveHandoff } from "@/lib/uploads/handoff";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

/**
 * The phone exchanges the code it scanned for a handoff it may deliver to.
 * Same-origin only (the page at /h/<code> is ours), so no CORS. The per-IP
 * limiter is a courtesy, not the defence: what protects the code is its ~71
 * bits plus the durable per-row counter in resolveHandoff.
 */
export async function POST(req: Request) {
  const rl = rateLimitInfo("handoff-resolve", clientIp(req), { max: 30, windowMs: 10 * 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl);
  const body = await readJson<{ code?: unknown }>(req, 1_000);
  if (!body.ok) return jsonError(body.error, 400);
  if (typeof body.value.code !== "string" || body.value.code.length > 64) return jsonError("invalid_body", 400);
  const r = await resolveHandoff(body.value.code);
  if (!r.ok) return jsonError(r.code, HANDOFF_STATUS[r.code] ?? 400);
  return NextResponse.json(r);
}
