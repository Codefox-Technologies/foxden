import { NextResponse } from "next/server";
import { CONFIG_FIELDS } from "@/lib/app-config-core";
import { config } from "@/lib/app-config";
import { botServiceSecret, deploymentMode } from "@/lib/deployment";
import { sameSecret } from "@/lib/secret-compare";

export const dynamic = "force-dynamic";

/**
 * Settings-managed configuration for bot-service.
 *
 * bot-service runs in its own container with its own environment and no
 * database, so anything an admin sets in Settings → Install has to be handed to
 * it rather than read. It pulls this once at startup, before its own `config`
 * object is built (see bot-service/src/boot.ts), so every existing consumer
 * keeps reading `process.env` exactly as it always has.
 *
 * Authenticated with BOT_SERVICE_SECRET — the same shared secret the app
 * already uses to dispatch TO the fleet, just in the other direction. There is
 * no session here: the caller is a container, not a person. This returns a
 * credential (the bot's Google password), so a missing or wrong secret is a
 * flat 401 and an unset secret refuses everyone rather than defaulting open.
 */
function authorized(req: Request): boolean {
  const expected = botServiceSecret();
  // No secret configured ⇒ nobody is authorized. The alternative — treating an
  // unset secret as "no auth required" — would serve the bot's credentials to
  // anything that could reach the port.
  if (!expected) return false;
  const got = req.headers.get("x-bot-secret");
  if (!got) return false;
  return sameSecret(got, expected);
}

export async function GET(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Only fields explicitly marked for the fleet. An allowlist, not a filter on
  // secrecy: the app's own secrets (the Resend key, the sign-in client) are
  // secrets too, and the bot has no business holding them.
  const out: Record<string, string> = {};
  for (const field of CONFIG_FIELDS) {
    if (!field.botService) continue;
    const value = config(field.key);
    if (value !== undefined) out[field.key] = value;
  }
  // `managed` gates the bot's brand layer (tile beats, the beat verb, targeted
  // presentation): Codefox content goes into calls only on a managed box. The
  // bot reads anything but a literal `true` as off.
  return NextResponse.json({ env: out, managed: deploymentMode() === "managed" });
}
