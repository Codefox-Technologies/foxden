import { NextResponse } from "next/server";
import { appBase, passkeyRpId } from "@/lib/deployment";

export const dynamic = "force-dynamic";

/**
 * WebAuthn Related Origin Requests: a browser asks `https://<PASSKEY_RP_ID>/.well-known/webauthn` whether the page it
 * is on may use passkeys made for that RP ID (lib/secret/client.ts). It names Arctic's own address and the RP ID's,
 * whatever Host asked, and is 404 while `PASSKEY_RP_ID` is unset. Public: the proxy's matcher leaves it out. Answered at
 * the host's root only, so a box with a base path has to map it at its edge.
 */
export function GET() {
  const rpId = passkeyRpId();
  if (!rpId) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const own = URL.parse(appBase())?.origin;
  const origins = [...new Set([...(own ? [own] : []), `https://${rpId}`])];
  return NextResponse.json({ origins }, { headers: { "Cache-Control": "public, max-age=300" } });
}
