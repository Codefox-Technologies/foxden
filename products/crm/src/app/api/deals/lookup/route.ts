import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { listBoardDeals } from "@/modules/deals/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Deal lookup for Pulse's onboarding wizard.
 *
 * Pulse used to ask a human to paste a Fennec deal URL by hand, which is how
 * you get typos, dead links and organisations that cannot be traced back to
 * the deal that paid for them. Pulse now offers a searchable picker instead,
 * and this is what fills it.
 *
 * Read-only and machine-authenticated: bearer token equal to
 * PULSE_HANDOFF_SECRET, the secret the two products already share for the
 * closed-won handoff in the other direction. Constant-time comparison, no
 * session. Fail-closed in the same shape as the handoff receiver — without the
 * secret this returns an empty list rather than an error, so an unconfigured
 * deployment simply shows Pulse no deals.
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

  // includeClosed: an onboarding wizard is usually run just after a deal is
  // won, and the board default hides closures older than 30 days.
  // listBoardDeals caps at BOARD_DEAL_LIMIT, far above this picker's cap, so
  // MAX_RESULTS still decides `truncated` — with a query this is a handful of
  // rows either way.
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
