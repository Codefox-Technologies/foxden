import { NextResponse } from "next/server";
import { HANDOFF_STATUS, MAX_HANDOFF_PNG_BYTES, captureHandoff } from "@/lib/uploads/handoff";
import { jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

/** The phone's upload: bytes and a state change on the row, nothing else. Keyed on the handoff — the one identifier the caller cannot rotate. */
export async function POST(req: Request) {
  const body = await readJson<{ handoffId?: unknown; pngBase64?: unknown }>(req, Math.ceil(MAX_HANDOFF_PNG_BYTES * 4 / 3) + 1_000);
  if (!body.ok) return jsonError(body.error, body.error === "payload_too_large" ? 413 : 400);
  const { handoffId, pngBase64 } = body.value;
  if (typeof handoffId !== "string" || typeof pngBase64 !== "string") return jsonError("invalid_body", 400);
  const rl = rateLimitInfo("handoff-deliver", handoffId, { max: 10, windowMs: 10 * 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl);
  const r = await captureHandoff(handoffId, Buffer.from(pngBase64, "base64"));
  if (!r.ok) return jsonError(r.code, HANDOFF_STATUS[r.code] ?? 400);
  return NextResponse.json({ ok: true });
}
