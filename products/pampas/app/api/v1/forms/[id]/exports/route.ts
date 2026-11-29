import { eq } from "drizzle-orm";
import { apiGate } from "@/lib/api/gate";
import { problem } from "@codefox/shared/http/problems";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { enqueueCsvExport } from "@/lib/exports/run";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/forms/{id}/exports — enqueue the CSV export job and answer 202
 * (ruling 12: honest about being a job — poll GET /api/v1/exports/{id}).
 * Read scope on purpose: §11's table classes exporting as a read. The job
 * inherits `runCsvExport`'s own filter (excludes test rows, includes
 * suspected spam — the known divergence raised in the plan).
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return problem(404, "Not found", "There is no form with that id", gate.headers);
  const exportId = await enqueueCsvExport(id, {
    actor: { type: "apiKey", id: gate.key.id },
    auditMeta: { keyLabel: gate.key.label },
  });
  return Response.json({ id: exportId, status: "pending" }, { status: 202, headers: gate.headers });
}
