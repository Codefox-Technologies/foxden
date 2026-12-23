import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { backTo, doesNotWork, formOf, READER_HEADERS, tooMany } from "@/lib/campaigns/reader-http";
import { getDb } from "@/lib/db/client";
import { answerBand, answerFormWords, recordAnswer } from "@/lib/feedback/answers";
import { cleanWords } from "@/lib/feedback/clean";
import { readIssued } from "@/lib/public/issued";
import { readAnswerToken } from "@/lib/feedback/tokens";
import { limitAfterVerify, publicToken } from "@/lib/public/guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The only way an answer is recorded: the email's link alone records nothing. The post must come from the page
 * and carry the token it issued when opened (`issued`), made no sooner than a person could act. The token is
 * verified before the limit: a valid one is limited by itself, since many readers share a mail provider's
 * address. No cookie is set.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403, headers: READER_HEADERS });
  const raw = (await params).token;
  const token = publicToken(raw);
  const valid = token !== null && readAnswerToken(token) !== null;
  if (!limitAfterVerify("answers", { valid, ip: clientIp(req) ?? null, token: token ?? raw })) return tooMany();
  if (!valid) return doesNotWork();
  const at = `/f/${encodeURIComponent(token)}`;
  const db = getDb();
  const words = await answerFormWords(db, token);
  if (words === null) return backTo(at);
  const form = await formOf(req);
  const score = form.get("score") ?? form.get("pressed");
  // Sent back, the number they chose stays marked (never chosen), so pressing Send again is all it takes.
  const keep = typeof score === "string" && /^\d{1,2}$/.test(score) ? `s=${score}&` : "";
  const issued = readIssued(form.get("issued"), token, "answer", words);
  if (issued === "changed") return backTo(`${at}?${keep}changed=1`);
  if (issued !== "ok") return backTo(`${at}?${keep}again=1`);
  const quote = form.get("quote") === "on" ? { on: true, name: form.get("quoteName"), nameAs: form.get("nameAs"), detail: form.get("detail"), wording: words } : { on: false };
  const done = await recordAnswer(db, token, { score, comment: form.get("comment"), quote }, { ip: clientIp(req) ?? null, userAgent: req.headers.get("user-agent") });
  // No number goes back to ask for one; a number off the scale was never on the page.
  if (done === "invalid") return score ? doesNotWork() : backTo(`${at}?missing=1`);
  if (done === "long") return backTo(`${at}?long=${cleanWords(form.get("comment"), Number.MAX_SAFE_INTEGER).length}`);
  if (done !== "done") return backTo(at);
  // The page is told the band, and reads no answer.
  const band = await answerBand(db, token);
  return backTo(`${at}?done=1${band ? `&b=${band}` : ""}`);
}
