import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { guideOriginAllowed, submitAllowed } from "@/lib/guides/guards";
import { guideByKey, requestGuide, viaOf, type GuideAnswer } from "@/lib/guides/request";
import { GUIDE_REQUEST_COPY } from "@/lib/guides/words";
import { pageSite } from "@/lib/pages/context";
import { renderNotice } from "@/lib/pages/render";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { keepVisitorField } from "@/lib/revenue/visitor-field";
import { siteVia } from "@/lib/sites/doors";
import { FORM_TOO_LARGE, PUBLIC_FORM_BYTES, readCappedForm } from "@/lib/public/body";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * No session and no cookie; the answer never says what Growth knows about the address. From the company's
 * website the door is its live site at that Origin that lists the guide, and only through it is `via` honoured.
 * A plain post goes back only to a live page or post that shows the guide, never to an address the request gave.
 */
const HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } as const;

const STATUS: Record<GuideAnswer["kind"], number> = { done: 200, invalid: 422, captcha: 409, closed: 503, archived: 410 };

function corsOf(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  return origin ? { "access-control-allow-origin": origin, vary: "origin" } : {};
}

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  const { key } = await params;
  const json = (req.headers.get("accept") ?? "").includes("application/json");
  if (!submitAllowed(clientIp(req) ?? "unknown")) {
    return Response.json({ state: "too_many", message: GUIDE_REQUEST_COPY.tooMany }, { status: 429, headers: { ...HEADERS, "retry-after": "60" } });
  }
  const db = getDb();
  const guide = await guideByKey(db, key);
  if (!guide) return Response.json({ state: "not_found" }, { status: 404, headers: HEADERS });
  const door = await guideOriginAllowed(req, guide.id);
  if (!door) return Response.json({ state: "origin", message: GUIDE_REQUEST_COPY.origin }, { status: 403, headers: HEADERS });
  const values = await readCappedForm(req, PUBLIC_FORM_BYTES);
  if (!values) return Response.json(FORM_TOO_LARGE, { status: 413, headers: { ...HEADERS, ...corsOf(req) } });
  // Through a site's door a request is the script's unless it says the pop-up's: the company's own site serves no
  // download page, so its email's link must not point there.
  const { via, back } = await viaOf(db, guide, values, req.headers.get("origin"), door.kind === "site" ? (siteVia(values.get("via")) ?? "script") : "page");
  // A browser's Global Privacy Control is a no to ads here as on a form, while the company treats it as one.
  const gpc = req.headers.get("sec-gpc") === "1" && (await getRevenueSettings(db)).honourGpc;
  // The remembered browser's `_gv`, under the forms route's own rule.
  await keepVisitorField(req, values, gpc, db);
  const answer = await requestGuide(db, guide, { values, via, ip: clientIp(req) ?? null, userAgent: req.headers.get("user-agent"), gpc });
  // The address is not echoed, so the body is the same for every address.
  const body: Record<string, unknown> =
    answer.kind === "done" ? { state: "done", message: answer.message, download: answer.download } : answer.kind === "invalid" ? { state: "invalid", errors: answer.errors } : { state: answer.kind };
  const status = STATUS[answer.kind];
  if (json) return Response.json(body, { status, headers: { ...HEADERS, ...corsOf(req) } });
  if (back) return new Response(null, { status: 303, headers: { ...HEADERS, location: `${back.address}?guide=${encodeURIComponent(answer.kind)}#${back.blockId}` } });
  const site = await pageSite(db);
  const words =
    answer.kind === "done"
      ? { title: guide.title, body: answer.message }
      : answer.kind === "invalid"
        ? { title: guide.title, body: Object.values(answer.errors)[0] ?? GUIDE_REQUEST_COPY.emailError }
        : { title: guide.title, body: answer.kind === "captcha" ? GUIDE_REQUEST_COPY.captcha : answer.kind === "archived" ? GUIDE_REQUEST_COPY.archived : GUIDE_REQUEST_COPY.closed };
  const page = renderNotice({ company: site.company, companyAccent: site.companyAccent, baseUrl: site.baseUrl, address: site.baseUrl }, words);
  return new Response(page.html, { status, headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } });
}
