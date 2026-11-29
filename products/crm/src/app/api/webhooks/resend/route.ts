import { NextRequest, NextResponse } from "next/server";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { applyEmailEvent } from "@/modules/messaging/service";
import { verifySvixSignature } from "@codefox/shared/contracts/svix.ts";

export const runtime = "nodejs";

/**
 * Resend delivery events (svix-signed). Verified against
 * RESEND_WEBHOOK_SECRET (whsec_...) — signed content is
 * `${svix-id}.${svix-timestamp}.${body}`, HMAC-SHA256, base64.
 */
function verifySvix(req: NextRequest, rawBody: string, secret: string): boolean {
  return verifySvixSignature(
    {
      id: req.headers.get("svix-id"),
      timestamp: req.headers.get("svix-timestamp"),
      signatures: req.headers.get("svix-signature"),
    },
    rawBody,
    secret,
  );
}

const EVENT_MAP: Record<string, "email.delivered" | "email.opened" | "email.clicked" | "email.bounced"> = {
  "email.delivered": "email.delivered",
  "email.opened": "email.opened",
  "email.clicked": "email.clicked",
  "email.bounced": "email.bounced",
};

export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = env().RESEND_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "resend webhook not configured" }, { status: 503 });
  }

  const rawBody = await req.text();
  if (!verifySvix(req, rawBody, secret)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }

  let event: { type?: string; created_at?: string; data?: { email_id?: string } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  const mapped = event.type ? EVENT_MAP[event.type] : undefined;
  const resendId = event.data?.email_id;
  if (!mapped || !resendId) {
    return NextResponse.json({ ignored: true }, { status: 200 });
  }

  const occurredAt = event.created_at ? new Date(event.created_at) : new Date();
  await db.transaction((tx) => applyEmailEvent(tx, resendId, mapped, occurredAt));

  return NextResponse.json({ ok: true }, { status: 200 });
}
