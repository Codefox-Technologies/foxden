import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { organizationView, patchOrganizationRoute } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

/**
 * The organization's identity and its defaults.
 *
 * Readable by every member, writable only by an admin — the same split the
 * notetaker endpoint uses, and for the same reason: "what level do my meetings
 * start at" is something a member needs to be able to look up, while changing
 * it decides what happens to everybody's.
 *
 * Both come from the org row, never the caller's email: `EXPLICIT_ORG_DOMAINS`
 * maps several domains into one org, so a member's own domain can name a
 * different company. The domain is a fact; the name is seeded from it
 * ("acme.com" → "Acme") and an admin can correct it, because it is the name
 * every "Everyone at …" line prints.
 *
 * With Codefox Admin connected the name is Admin's (`lib/workspace-profile.ts`):
 * the read answers Admin's name with `nameFromAdmin`, and a rename is refused.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await organizationView(ctx));
}

/** Rename the company or set its default sharing level; the rules are `patchOrganizationRoute` (lib/settings-handlers.ts). */
export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return patchOrganizationRoute(ctx, req);
}
