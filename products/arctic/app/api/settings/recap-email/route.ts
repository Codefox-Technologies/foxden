import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { recapEmailRoute, setRecapEmailRoute } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

/**
 * The caller's recap switches, both about meetings they OWN (lib/recap-email.ts).
 * Personal: every member reads and writes only their own. The rules are in
 * lib/settings-handlers.ts, shared with get_settings and set_recap_email.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return recapEmailRoute(ctx);
}

export async function PUT(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return setRecapEmailRoute(ctx, req);
}
