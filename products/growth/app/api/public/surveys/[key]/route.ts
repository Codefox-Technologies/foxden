import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { answerAllowed, answerOriginAllowed, answerTarget, recordWebAnswer, WEB_ANSWER_LIMITS } from "@/lib/feedback/web-answers";
import { knownPerson } from "@/lib/feedback/known";
import { readCapped } from "@/lib/public/body";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * A form-encoded body, so a simple cross-origin request with no preflight. An Origin the site (or, for a link,
 * Growth's host or a page domain) does not hold gets 403 with no CORS header. The answer never carries anything
 * stored.
 */
const BASE_HEADERS = { "cache-control": "no-store", vary: "origin", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } as const;

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  const { key } = await params;
  if (!/^[a-z0-9]{6,20}$/.test(key)) return new Response(null, { status: 404, headers: BASE_HEADERS });
  const origin = req.headers.get("origin");
  const db = getDb();
  const target = await answerTarget(db, key);
  const cors = (o: string) => ({ ...BASE_HEADERS, "access-control-allow-origin": o, "content-type": "application/json" });
  if (target === "closed") return origin ? Response.json({ state: "closed" }, { status: 200, headers: cors(origin) }) : Response.json({ state: "closed" }, { headers: BASE_HEADERS });
  if (!(await answerOriginAllowed(target, origin))) return new Response(null, { status: 403, headers: BASE_HEADERS });
  const headers = cors(origin!);
  const bytes = await readCapped(req, WEB_ANSWER_LIMITS.body);
  if (!bytes) return Response.json({ state: "invalid", errors: { form: "size" } }, { status: 413, headers });
  if (!answerAllowed(key, clientIp(req) ?? null)) return Response.json({ state: "too_many" }, { status: 429, headers });
  const form = new URLSearchParams(new TextDecoder().decode(bytes));
  // A remembered, joined browser or a fresh handle from an email link; anyone else is nobody.
  const who = form.has("v") || form.has("k") ? await knownPerson(db, { visitor: form.get("v"), handle: form.get("k") }) : null;
  const done = await recordWebAnswer(db, target, form, new Date(), who);
  if (done.state === "done") return Response.json({ state: "done", a: done.a }, { headers });
  return Response.json(done, { status: done.state === "invalid" ? 400 : 200, headers });
}
