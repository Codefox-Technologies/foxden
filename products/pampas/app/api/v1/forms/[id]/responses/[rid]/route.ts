import { apiGate, rateLimitSubject } from "@/lib/api/gate";
import { rateLimitRefund } from "@codefox/shared/http/rate-limit";
import { problem } from "@codefox/shared/http/problems";
import { env } from "@/lib/config/env";
import { deleteResponseAsOperator, getResponseDetail } from "@/lib/responses/admin";

type Ctx = { params: Promise<{ id: string; rid: string }> };

/** One body for every miss — unknown rid and another form's rid are the same missing. */
const RESPONSE_NOT_FOUND = "There is no response with that id";

/** Never resume, rights or session tokens, or storage keys. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const { id, rid } = await ctx.params;
  const detail = await getResponseDetail(id, rid);
  if (!detail) return problem(404, "Not found", RESPONSE_NOT_FOUND, gate.headers);
  const { definition: _definition, response, answers, ...rest } = detail;
  // File URLs come back as signed paths — absolute them against FORMS_ORIGIN,
  // the host that serves /api/public/files (§4: emitted URLs never use the
  // request Host).
  const origin = env().FORMS_ORIGIN;
  return Response.json(
    {
      ...rest,
      response: {
        ...response,
        submittedAt: response.submittedAt ? response.submittedAt.toISOString() : null,
        editedAt: response.editedAt ? response.editedAt.toISOString() : null,
        deletedAt: response.deletedAt ? response.deletedAt.toISOString() : null,
      },
      answers: answers.map((a) =>
        a.files ? { ...a, files: a.files.map((f) => ({ ...f, url: f.url ? origin + f.url : null })) } : a,
      ),
    },
    { headers: gate.headers },
  );
}

/** A response the form does not own is missing, never forbidden. */
export async function DELETE(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "readwrite", { bucket: "api_destructive" });
  if (gate instanceof Response) return gate;
  const { id, rid } = await ctx.params;
  const result = await deleteResponseAsOperator(id, rid, { type: "apiKey", id: gate.key.id }, { keyLabel: gate.key.label });
  if (!result.ok) {
    // A miss deleted nothing: give its token back, as MCP's delete_response does.
    rateLimitRefund("api_destructive", rateLimitSubject(gate.key));
    return problem(404, "Not found", RESPONSE_NOT_FOUND, gate.headers);
  }
  return Response.json({ ok: true, alreadyDeleted: result.alreadyDeleted }, { headers: gate.headers });
}
