import { apiGate } from "@/lib/api/gate";
import { problem } from "@codefox/shared/http/problems";
import { getFormDetail } from "@/lib/forms/admin";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/v1/forms/{id} — FormSummary + workingDefinition + definitionRevision.
 * The query is `getFormDetail`, shared with MCP's `get_form`.
 */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const row = await getFormDetail(id);
  if (!row) return problem(404, "Not found", "There is no form with that id", gate.headers);
  return Response.json({ ...row, createdAt: row.createdAt.toISOString() }, { headers: gate.headers });
}
