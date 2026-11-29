import { eq } from "drizzle-orm";
import { apiGate } from "@/lib/api/gate";
import { problem } from "@codefox/shared/http/problems";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { aggregateSummary } from "@/lib/summary/aggregate";
import { summaryStats } from "@/lib/summary/stats";
import { responseFilterQuerySchema } from "../responses/schemas";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/v1/forms/{id}/summary — the dashboard summary's numbers exactly:
 * `aggregateSummary` + `summaryStats` under `{ testMode: form.testMode }`, as
 * the page passes it (app/(admin)/forms/[id]/summary/page.tsx:211-212). The
 * responses LIST does not filter testMode — the summary is the side of plan 8
 * ruling 5's split that does.
 */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const [form] = await db.select({ testMode: forms.testMode }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return problem(404, "Not found", "There is no form with that id", gate.headers);

  const query = responseFilterQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  const filter = { filter: query.filter, verified: query.verified, recipientId: query.recipient_id };
  const [questions, stats] = await Promise.all([
    aggregateSummary(id, filter, { testMode: form.testMode }),
    summaryStats(id, filter, { testMode: form.testMode }),
  ]);
  return Response.json({ questions, stats }, { headers: gate.headers });
}
