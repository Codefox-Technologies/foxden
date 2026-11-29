import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { integrationsView } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

/** Surfaces which integrations are wired up, so the UI can guide setup (`integrationsView`, also in get_settings). */
export async function GET() {
  const ctx = await getSessionCtx().catch(() => null);
  return NextResponse.json(await integrationsView(ctx?.orgId));
}
