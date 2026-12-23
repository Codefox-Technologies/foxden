import { backTo, formOf, READER_HEADERS } from "@/lib/campaigns/reader-http";
import { getDb } from "@/lib/db/client";
import { optOutByToken } from "@/lib/outbound/optout";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * RFC 8058: a mail app posts with no cookie and no Origin and gets 200 with no redirect, however often it comes.
 * A token this server did not sign gets an empty 200 too, so the answer never tells which addresses are real.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const form = await formOf(req);
  const page = form.get("from") === "page";
  const done = await optOutByToken(getDb(), token, page ? "page" : "one_click");
  if (page && done === "done") return backTo(`/stop/${token}`);
  return new Response(done === "done" ? "You will not hear from us again." : "", { status: 200, headers: READER_HEADERS });
}
