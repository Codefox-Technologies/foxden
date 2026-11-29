import { NextRequest, NextResponse } from "next/server";
import {
  culpeoLookupRequestSchema,
  culpeoLookupResponseSchema,
  verifyCulpeoRequest,
} from "@codefox/shared/contracts/culpeo-fennec.ts";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { clientIp } from "@/lib/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import { findPeopleForCulpeo } from "@/modules/integrations/culpeo/service";

export const runtime = "nodejs";

/**
 * `POST /api/integrations/culpeo/lookup`: Culpeo asks who a visitor is, by the email they gave (FNC-550), for the
 * line in its conversation panel. Cape's lookup door (`../../cape/lookup/route.ts`): a read that returns personal
 * data, so the request is timestamped and signed over `${timestamp}.${body}` with the pair secret, 300 s skew
 * (`@codefox/shared/contracts/culpeo-fennec`). Culpeo asks when a person opens the panel, so 120 a minute is plenty.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = env().CULPEO_FENNEC_SECRET;
  if (!features.culpeoLink() || !secret) {
    return NextResponse.json({ error: "Culpeo lookup not configured" }, { status: 503 });
  }
  if (!rateLimit(`culpeo-lookup:${clientIp(req.headers)}`, 120, 60_000)) {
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
  const request = culpeoLookupRequestSchema.safeParse(body);
  if (!request.success) return NextResponse.json({ error: "email_expected" }, { status: 400 });

  const matches = await findPeopleForCulpeo(db, request.data.email);
  return NextResponse.json(culpeoLookupResponseSchema.parse({ matches }), { headers: { "cache-control": "no-store" } });
}
