import { textParam } from "@codefox/shared/list/params.ts";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { exportZip } from "@/lib/analytics/export";
import { filtersFromParams } from "@/lib/analytics/query";
import { readWebsiteQuestion } from "@/lib/analytics/website";
import { readDays, readScope, websiteCsv, websiteResults } from "@/lib/revenue/results";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** For everyone who can use Growth. With `all=1`, the zip of every table of the question as the page draws it. */
export async function GET(req: Request): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const q = new URL(req.url).searchParams;
  const scope = readScope(textParam(q.get("site") ?? undefined));
  if (q.get("all") === "1") {
    const asked = readWebsiteQuestion(scope, { period: q.get("period") ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined, compare: q.get("compare") ?? undefined, filters: filtersFromParams(q.getAll("filter")) });
    if ("error" in asked) return new Response(asked.error, { status: 400, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    const { name, zip } = await exportZip(getDb(), asked);
    return new Response(new Uint8Array(zip), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });
  }
  const r = await websiteResults(getDb(), scope, readDays(q.get("days")));
  return new Response(websiteCsv(r), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="website-${r.from}-to-${r.to}.csv"`, "cache-control": "no-store" },
  });
}
