import { NextResponse } from "next/server";
import { stopReminders } from "@/lib/recipients/reminders";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

// POST /api/public/recipients/stop — flip reminders_stopped for the
// recipient a stop token names. ALWAYS 200 { stopped: true } whether the
// token verified or not (ruling 9 + no-oracle: a stop probe learns
// nothing). Origin: ours only (FORMS_ORIGIN/BASE_URL) — the hosted /stop
// page is the only caller, so no form allowlist applies here.

export async function OPTIONS(req: Request) {
  const o = checkOrigin(req, []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function POST(req: Request) {
  const o = checkOrigin(req, []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("stop", clientIp(req), { max: 10, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const body = await readJson<{ token?: unknown }>(req, 1_000);
  if (!body.ok) return jsonError(body.error, 400, {}, h);

  // A missing or malformed token is just an invalid one — same 200.
  if (typeof body.value.token === "string") await stopReminders(body.value.token);
  return NextResponse.json({ stopped: true }, { headers: h });
}
