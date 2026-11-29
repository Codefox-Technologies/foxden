import { NextRequest, NextResponse } from "next/server";
import {
  contactLookupRequestSchema,
  contactLookupResponseSchema,
  verifyContactLookup,
} from "@codefox/shared/contracts/contact-lookup.ts";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { clientIp } from "@/lib/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import { findContactsForCape } from "@/modules/integrations/cape/lookup";

export const runtime = "nodejs";

/**
 * `POST /api/integrations/cape/lookup` — Cape asks who is on a number (stage 9, plan 06 P3): the name and company
 * on its ringing card and calls list, and Fennec's do-not-call flag for its dial (D24).
 *
 * A read that returns personal data, so unlike the event webhooks a replay matters: the request is timestamped and
 * signed over `${timestamp}.${body}` with the pair secret, 300 s skew (`@codefox/shared/contracts/contact-lookup`).
 * Cape calls it server-side only, with an 800 ms budget: for names a 24 h cache, but before every dial it asks again
 * and needs an answer from the last 60 s (Cape full review, outbound C1). 600 a minute still covers a full power run.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = env().CAPE_FENNEC_SECRET;
  if (!features.capeWebhook() || !secret) {
    return NextResponse.json({ error: "Cape lookup not configured" }, { status: 503 });
  }
  if (!rateLimit(`cape-lookup:${clientIp(req.headers)}`, 600, 60_000)) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }
  const rawBody = await req.text();
  const verified = verifyContactLookup({ rawBody, headers: req.headers, secret });
  if (!verified.ok) return NextResponse.json({ error: verified.code }, { status: 401 });

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  const request = contactLookupRequestSchema.safeParse(body);
  if (!request.success) return NextResponse.json({ error: "e164_expected" }, { status: 400 });

  const matches = await findContactsForCape(db, request.data.e164);
  return NextResponse.json(contactLookupResponseSchema.parse({ matches }), { headers: { "cache-control": "no-store" } });
}
