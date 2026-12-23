import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { organizationView, patchOrganizationRoute } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

/**
 * Readable by every member, writable by an admin. Read from the org row, never the caller's email:
 * `EXPLICIT_ORG_DOMAINS` maps several domains into one org, so a member's own domain can name a different
 * company. With Codefox Admin connected the name is Admin's and a rename is refused.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await organizationView(ctx));
}

export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return patchOrganizationRoute(ctx, req);
}
