import { NextResponse } from "next/server";
import { CONFIG_FIELDS } from "@/lib/app-config-core";
import { config } from "@/lib/app-config";
import { botServiceSecret, deploymentMode } from "@/lib/deployment";
import { sameSecret } from "@/lib/secret-compare";

export const dynamic = "force-dynamic";

/**
 * The bot-service has no database, so it pulls the settings it needs once at startup, before its `config` is
 * built (bot-service/src/boot.ts). Authenticated with BOT_SERVICE_SECRET. This returns a credential (the bot's
 * Google password), so a missing or wrong secret is a flat 401.
 */
function authorized(req: Request): boolean {
  const expected = botServiceSecret();
  // An unset secret refuses everyone: treating it as "no auth required" would serve the bot's credentials to
  // anything that reaches the port.
  if (!expected) return false;
  const got = req.headers.get("x-bot-secret");
  if (!got) return false;
  return sameSecret(got, expected);
}

export async function GET(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // An allowlist of fields marked for the fleet: the app's own secrets are none of the bot's business.
  const out: Record<string, string> = {};
  for (const field of CONFIG_FIELDS) {
    if (!field.botService) continue;
    const value = config(field.key);
    if (value !== undefined) out[field.key] = value;
  }
  // `managed` gates the bot's brand layer: Codefox content goes into calls only on a managed box. The bot reads
  // anything but a literal `true` as off.
  return NextResponse.json({ env: out, managed: deploymentMode() === "managed" });
}
