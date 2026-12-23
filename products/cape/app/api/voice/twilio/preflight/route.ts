import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/config/env";
import { verifyWebhook } from "@/lib/driver/twilio/webhook";

export const dynamic = "force-dynamic";

/**
 * `Device.runPreflight` with `fakeMicInput` needs a call that echoes its own media back. It touches no interaction, so nothing
 * is persisted; it answers only a signed request from the pre-flight App.
 */
export async function POST(req: NextRequest) {
  const v = await verifyWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  const app = env().TWILIO_PREFLIGHT_APP_SID;
  if (!v.params || !app || v.params.get("AccountSid") !== v.credentials!.accountSid || v.params.get("ApplicationSid") !== app)
    return new NextResponse("not the pre-flight application", { status: 403 });
  return new NextResponse("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response><Echo/></Response>",
    { headers: { "content-type": "text/xml", "cache-control": "no-store" } });
}
