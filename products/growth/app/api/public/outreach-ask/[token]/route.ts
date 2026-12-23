import { answerAsk, readAskToken } from "@/lib/outbound/ask";
import { ASK_COPY } from "@/lib/outbound/words";
import { getDb } from "@/lib/db/client";
import { backTo, doesNotWork, formOf, mayAct, READER_HEADERS, tooMany } from "@/lib/campaigns/reader-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The page's own form (`same-origin`), or a person's direct request (`none`). */
function fromThePage(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  return site === null || site === "same-origin" || site === "none";
}

/**
 * One answer per token: a second Yes changes nothing, and No means they are never asked again. A GET changes
 * nothing. Only a post from the page itself is taken, so nobody can answer for the person. The browser is kept
 * as manager-only evidence.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token: raw } = await params;
  // The token first: only one that does not check out counts towards the limit.
  let parts: ReturnType<typeof readAskToken> = null;
  try {
    parts = readAskToken(decodeURIComponent(raw));
  } catch {
    parts = null;
  }
  if (!parts) return mayAct(req, raw) ? doesNotWork() : tooMany();
  if (!fromThePage(req)) return new Response(ASK_COPY.crossSite, { status: 403, headers: READER_HEADERS });
  const form = await formOf(req);
  const choice = form.get("choice") === "no" ? "no" : form.get("choice") === "yes" ? "yes" : null;
  if (!choice) return doesNotWork();
  const done = await answerAsk(getDb(), parts, choice, { browser: req.headers.get("user-agent") });
  if ("error" in done) return doesNotWork();
  return backTo(`/ask/${encodeURIComponent(raw)}?answered=${done.answered === "already" && choice === "yes" ? "already" : choice}`);
}
