import { apiGate } from "@/lib/api/gate";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { updateWorkingDefinition } from "@/lib/forms/service";
import { updateDefinitionBodySchema } from "../../schemas";

type Ctx = { params: Promise<{ id: string }> };

/** Raw-body cap mirroring the admin definition route (and the service's own guard). */
const BODY_MAX_BYTES = 2 * 1024 * 1024;

/** PUT /api/v1/forms/{id}/definition — save the working definition at a revision. */
export async function PUT(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "readwrite");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const text = await req.text();
  if (text.length > BODY_MAX_BYTES) {
    return problem(413, "Payload too large", `The request body exceeds ${BODY_MAX_BYTES} bytes`, gate.headers);
  }
  let json: unknown;
  try {
    json = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    return problem(400, "Invalid body", "The request body must be JSON", gate.headers);
  }
  const parsed = updateDefinitionBodySchema.safeParse(json);
  if (!parsed.success) return zodProblem(parsed.error, gate.headers);

  const result = await updateWorkingDefinition(
    id,
    { definition: parsed.data.definition, revision: parsed.data.revision },
    { type: "apiKey", id: gate.key.id },
    { auditMeta: { keyLabel: gate.key.label } },
  );
  if (!result.ok) {
    switch (result.code) {
      case "form_not_found":
        return problem(404, "Not found", "There is no form with that id", gate.headers);
      case "revision_conflict":
        return problem(409, "Conflict", "The working definition changed since this revision was read", gate.headers, {
          code: "revision_conflict",
        });
      case "definition_invalid":
        // Paths and codes only — issue messages can quote definition content.
        return problem(422, "Validation failed", "The definition is invalid", gate.headers, {
          code: "definition_invalid",
          issues: (result.issues ?? []).map((i) => ({ path: i.path, code: i.code })),
        });
      case "too_large": // unreachable behind the raw-body cap above
        return problem(413, "Payload too large", `The definition exceeds ${BODY_MAX_BYTES} bytes`, gate.headers);
    }
  }
  return Response.json({ revision: result.revision, cssReport: result.cssReport }, { headers: gate.headers });
}
