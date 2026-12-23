import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { backTo, doesNotWork, formOf, READER_HEADERS, tooMany } from "@/lib/campaigns/reader-http";
import { getDb } from "@/lib/db/client";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { readIssued } from "@/lib/public/issued";
import { cookieFrom, staffPresence } from "@/lib/feedback/staff";
import { agreeFormWords, saveTestimonial, withdrawTestimonialByToken } from "@/lib/feedback/testimonials";
import { readAgreementToken, readTestimonialToken, readWithdrawToken } from "@/lib/feedback/tokens";
import { limitAfterVerify, publicToken } from "@/lib/public/guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The link alone agrees to nothing and withdraws nothing: each post carries the token its page issued
 * (`issued`), bound to the link, the form's purpose and the sentence shown, no sooner than a person could act,
 * and a box a person must tick. The token is verified before the limit. No cookie.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403, headers: READER_HEADERS });
  const raw = (await params).token;
  const token = publicToken(raw);
  const valid = token !== null && (readTestimonialToken(token) !== null || readAgreementToken(token) !== null || readWithdrawToken(token) !== null);
  if (!limitAfterVerify("testimonials", { valid, ip: clientIp(req) ?? null, token: token ?? raw })) return tooMany();
  if (!valid) return doesNotWork();
  const db = getDb();
  const form = await formOf(req);
  const at = `/t/${encodeURIComponent(token)}`;
  const request = { ip: clientIp(req) ?? null, userAgent: req.headers.get("user-agent") };
  if (form.get("action") === "withdraw") {
    if (readIssued(form.get("issued"), token, "withdraw") !== "ok") return backTo(`${at}?withdraw=1&again=1`);
    if (form.get("sure") !== "yes") return backTo(`${at}?withdraw=1&missing=1`);
    const done = await withdrawTestimonialByToken(db, token, new Date(), request);
    return done === "invalid" ? doesNotWork() : backTo(at);
  }
  // A withdraw-only link (a signed release's) never agrees to anything.
  if (readWithdrawToken(token)) return backTo(at);
  // The team's session signs nobody's agreement: refused while it signs someone in, noted when it is only a
  // cookie.
  const staff = await staffPresence(db, cookieFrom(req.headers.get("cookie"), SESSION_COOKIE));
  if (staff === "signed_in") return backTo(at);
  const words = await agreeFormWords(db, token);
  if (words === null) return backTo(at);
  const issued = readIssued(form.get("issued"), token, "agree", words);
  if (issued === "changed") return backTo(`${at}?changed=1`);
  if (issued !== "ok") return backTo(`${at}?again=1`);
  const done = await saveTestimonial(
    db,
    token,
    { agree: form.get("agree") === "yes", text: form.get("text"), name: form.get("name"), nameAs: form.get("nameAs"), detail: form.get("detail"), wording: words },
    { ...request, ...(staff === "cookie" ? { staffCookie: true } : {}) },
  );
  if (done === "invalid") return backTo(`${at}?missing=1`);
  return backTo(done === "done" ? `${at}?done=1` : at);
}
