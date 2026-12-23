import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { surveyWebAnswers } from "@/lib/db/schema";
import { linkPageAnswer } from "@/lib/feedback/link-answer";
import { liveLinkSurvey } from "@/lib/feedback/link-page";
import { readWebAnswerToken, WEB_ANSWER_LIMITS } from "@/lib/feedback/web-answers";
import { readCapped } from "@/lib/public/body";
import { POST as answer } from "../route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The answer goes through the answer route itself (`../route.ts`), so the same key, origin, stamp, honeypot
 * and limits hold.
 */
export async function POST(req: Request, ctx: { params: Promise<{ key: string }> }): Promise<Response> {
  const { key } = await ctx.params;
  // Capped before anything is read, as the answer route caps its own.
  const bytes = await readCapped(req, WEB_ANSWER_LIMITS.body);
  if (!bytes) return linkPageAnswer(key, await liveLinkSurvey(getDb(), key), { state: "invalid", errors: {} }, null, false);
  const body = new TextDecoder().decode(bytes);
  const second = new URLSearchParams(body).has("a");
  // The link page wears `no-referrer`, so a browser posts its plain form with `Origin: null`. Its fetch metadata
  // says the post came from the same site's page: that page's origin is the one the route checks.
  const headers = new Headers(req.headers);
  const same = sameOriginOf(req);
  if (same) headers.set("origin", same);
  const res = await answer(new Request(req.url.replace(/\/page$/, ""), { method: "POST", body, headers }), ctx);
  if (res.status === 403 || res.status === 404) return new Response(null, { status: res.status, headers: { "cache-control": "no-store" } });
  const said = (await res.json().catch(() => ({}))) as { state?: string; a?: string };
  const survey = await liveLinkSurvey(getDb(), key);
  if (said.state !== "done") return linkPageAnswer(key, survey, said.state === "too_many" ? { state: "too_many" } : said.state === "closed" ? "closed" : { state: "invalid", errors: {} }, null, second);
  const id = said.a ? readWebAnswerToken(said.a) : null;
  const [row] = id ? await getDb().select({ score: surveyWebAnswers.score, choices: surveyWebAnswers.choices, band: surveyWebAnswers.band }).from(surveyWebAnswers).where(eq(surveyWebAnswers.id, id)).limit(1) : [];
  return linkPageAnswer(key, survey, { state: "done", a: said.a!, answerId: id ?? "" }, row ?? null, second);
}

/**
 * A post the browser says came from a page of the same site, with no Origin to name it: Growth's host, or its
 * page domain's.
 */
function sameOriginOf(req: Request): string | null {
  if ((req.headers.get("origin") ?? "null") !== "null" || req.headers.get("sec-fetch-site") !== "same-origin") return null;
  const base = new URL(env().BASE_URL);
  const host = req.headers.get("host");
  return !host || host === base.host ? base.origin : `https://${host}`;
}
