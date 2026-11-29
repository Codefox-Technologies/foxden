import { eq } from "drizzle-orm";
import { apiGate } from "@/lib/api/gate";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { PublicFormsOff } from "@/lib/forms/public-forms";
import { DraftChanged, publishForm, RetentionInvalid, RetentionRequired } from "@/lib/forms/publish";
import { DefinitionInvalid } from "@/lib/forms/service";
import { publishFormBodySchema } from "../../schemas";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/v1/forms/{id}/publish — snapshot a version; retention must be explicit (§7). */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "readwrite");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  // The body is optional ({ retention? }): no body at all reads as {}.
  const text = await req.text();
  let json: unknown = {};
  if (text.trim() !== "") {
    try {
      json = JSON.parse(text);
    } catch {
      return problem(400, "Invalid body", "The request body must be JSON", gate.headers);
    }
  }
  const parsed = publishFormBodySchema.safeParse(json);
  if (!parsed.success) return zodProblem(parsed.error, gate.headers);

  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return problem(404, "Not found", "There is no form with that id", gate.headers);

  try {
    const { retention, revision } = parsed.data;
    const published = await publishForm(
      id,
      { type: "apiKey", id: gate.key.id },
      { ...(retention === undefined ? {} : { retention }), ...(revision === undefined ? {} : { revision }) },
    );
    return Response.json(published, { headers: gate.headers });
  } catch (e) {
    if (e instanceof PublicFormsOff) return problem(403, "Forbidden", e.message, gate.headers, { code: "public_forms_off" });
    if (e instanceof DraftChanged) {
      return problem(409, "Conflict", e.message, gate.headers, { code: "draft_changed" });
    }
    if (e instanceof RetentionRequired) {
      return problem(422, "Validation failed", "Publishing requires an explicit retention choice", gate.headers, {
        code: "retention_required",
      });
    }
    if (e instanceof RetentionInvalid) {
      return problem(422, "Validation failed", e.message, gate.headers, { code: "retention_invalid" });
    }
    if (e instanceof DefinitionInvalid) {
      // Paths and codes only — issue messages can quote definition content.
      return problem(422, "Validation failed", "The working definition is invalid", gate.headers, {
        code: "definition_invalid",
        issues: e.issues.map((i) => ({ path: i.path, code: i.code })),
      });
    }
    throw e;
  }
}
