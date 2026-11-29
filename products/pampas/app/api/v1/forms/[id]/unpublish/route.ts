import { apiGate, rateLimitSubject } from "@/lib/api/gate";
import { rateLimitRefund } from "@codefox/shared/http/rate-limit";
import { problem } from "@codefox/shared/http/problems";
import { unpublishForm } from "@/lib/forms/publish";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/v1/forms/{id}/unpublish — close to new responses; destructive bucket (ruling 5). */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "readwrite", { bucket: "api_destructive" });
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const result = await unpublishForm(id, { type: "apiKey", id: gate.key.id }, { keyLabel: gate.key.label });
  if (!result.ok) {
    // A miss destroyed nothing: give its token back, as MCP's unpublish_form does.
    rateLimitRefund("api_destructive", rateLimitSubject(gate.key));
    return problem(404, "Not found", "There is no form with that id", gate.headers);
  }
  return Response.json({ ok: true }, { headers: gate.headers });
}
