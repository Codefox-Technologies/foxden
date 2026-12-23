import { unsubscribeByToken } from "@/lib/campaigns/reader";
import { readUnsubscribeToken } from "@/lib/campaigns/tokens";
import { backTo, doesNotWork, formOf, mayAct, READER_HEADERS, tooMany } from "@/lib/campaigns/reader-http";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * RFC 8058: a mail app posts with no cookie and no Origin, and is answered 200 for a token this server signed,
 * however often it comes and from wherever.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  // The token first: a mail provider posts many readers' one-clicks from a few servers, so a signed token is never
  // refused for its address. Only one that does not check out counts towards the limit.
  if (!readUnsubscribeToken(token)) return mayAct(req, token) ? doesNotWork() : tooMany();
  const form = await formOf(req);
  const page = form.get("from") === "page";
  if ((await unsubscribeByToken(getDb(), token, page ? "page" : "one_click")) === "invalid") return doesNotWork();
  if (page) return backTo(`/u/${token}`);
  return new Response("You are unsubscribed.", { status: 200, headers: READER_HEADERS });
}
