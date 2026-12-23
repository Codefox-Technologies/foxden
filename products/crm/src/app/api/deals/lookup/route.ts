import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { listBoardDeals } from "@/modules/deals/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Deal lookup for Pulse's onboarding wizard. Read-only: a bearer token equal to PULSE_HANDOFF_SECRET,
 * compared in constant time, no session. Without the secret it answers an empty list, never an error.
 */

const MAX_RESULTS = 50;

function authorised(req: NextRequest, secret: string): boolean {
  const header = req.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  return safeEqual(presented, secret);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const secret = env().PULSE_HANDOFF_SECRET;
  if (!secret) return NextResponse.json({ deals: [] });
  if (!authorised(req, secret)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const query = req.nextUrl.searchParams.get("q")?.trim() || undefined;

  // includeClosed: the wizard usually runs just after a win, and the board hides old closures. MAX_RESULTS
  // still decides `truncated`: listBoardDeals caps at BOARD_DEAL_LIMIT, far above it.
  const rows = await listBoardDeals(db, { query, includeClosed: true });
  const origin = env().APP_ORIGIN.replace(/\/+$/, "");

  return NextResponse.json({
    deals: rows.slice(0, MAX_RESULTS).map((d) => ({
      id: d.id,
      title: d.title,
      companyName: d.companyName,
      contactName: d.contactName,
      stageName: d.stageName,
      status: d.status,
      url: `${origin}/deals/${d.id}`,
    })),
    truncated: rows.length > MAX_RESULTS,
  });
}
