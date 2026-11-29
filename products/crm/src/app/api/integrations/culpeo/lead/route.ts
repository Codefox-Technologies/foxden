import { NextRequest, NextResponse } from "next/server";
import {
  culpeoLeadRequestSchema,
  culpeoLeadResponseSchema,
  verifyCulpeoRequest,
} from "@codefox/shared/contracts/culpeo-fennec.ts";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { clientIp } from "@/lib/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import { leadFromCulpeoChat } from "@/modules/integrations/culpeo/service";

export const runtime = "nodejs";

/**
 * `POST /api/integrations/culpeo/lead`: "Add as a lead" in Culpeo's conversation panel (FNC-550). Signed as the
 * lookup is, beside it; a second press for the same conversation answers the same lead (`leadFromCulpeoChat`).
 * A person presses it, so 60 a minute is plenty.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = env().CULPEO_FENNEC_SECRET;
  if (!features.culpeoLink() || !secret) {
    return NextResponse.json({ error: "Culpeo lead not configured" }, { status: 503 });
  }
  if (!rateLimit(`culpeo-lead:${clientIp(req.headers)}`, 60, 60_000)) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }
  const rawBody = await req.text();
  const verified = verifyCulpeoRequest({ rawBody, headers: req.headers, secret });
  if (!verified.ok) return NextResponse.json({ error: verified.code }, { status: 401 });

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  const request = culpeoLeadRequestSchema.safeParse(body);
  if (!request.success) return NextResponse.json({ error: "invalid payload" }, { status: 400 });

  const lead = await leadFromCulpeoChat(db, request.data);
  return NextResponse.json(culpeoLeadResponseSchema.parse(lead), { headers: { "cache-control": "no-store" } });
}
