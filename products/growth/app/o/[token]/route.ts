import { after } from "next/server";
import { getDb } from "@/lib/db/client";
import { answerOpen } from "@/lib/tracking/http";
import { tokenOf } from "@/lib/campaigns/tokens";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Always the one-pixel image, never cached; an open is recorded after the answer, only for a token this server
 * signed.
 */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  return answerOpen(req, tokenOf(token), { db: getDb(), later: (task) => after(task) });
}
