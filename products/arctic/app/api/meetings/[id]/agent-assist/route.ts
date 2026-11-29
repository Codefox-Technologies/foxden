import { NextResponse } from "next/server";
import { isAgentAssistEnabled } from "@/features/sidecar/agent-assist/config";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function unavailable() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

/**
 * The private implementation is absent from the request path unless enabled —
 * the same fail-closed boundary the Sidecar and brand-moment routes draw: a
 * distribution without the feature must not merely refuse, it must not import
 * the module at all.
 */
export async function GET(req: Request, ctx: Ctx) {
  if (!isAgentAssistEnabled()) return unavailable();
  const { getAgentAssistRoute } = await import("@/features/sidecar/agent-assist/server");
  return getAgentAssistRoute(req, ctx, null);
}

/** Mutations share the same boundary. Authority is checked inside. */
export async function POST(req: Request, ctx: Ctx) {
  if (!isAgentAssistEnabled()) return unavailable();
  const { postAgentAssistRoute } = await import("@/features/sidecar/agent-assist/server");
  return postAgentAssistRoute(req, ctx, null);
}
