import { apiGate } from "@/lib/api/gate";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { setDestinationEnabled, updateDestination } from "@/lib/destinations/service";
import { patchDestinationBodySchema } from "../../recipients/schemas";

type Ctx = { params: Promise<{ id: string; did: string }> };

/** One body for every miss — unknown did and another form's did are the same missing. */
const DESTINATION_NOT_FOUND = "There is no destination with that id";

/** §11: everything beyond enable/disable and the Fennec mapping is dashboard-only. */
const PATCHABLE = new Set(["enabled", "mapping"]);

function mappingErrorDetail(code: string): string {
  if (code === "pairing_required") return "Fennec is not paired. Pairing is dashboard-only";
  if (code === "fennec_email_required") return "The mapping needs an email field: Fennec files each lead by its email";
  return "The mapping is not valid for this destination";
}

/**
 * PATCH /api/v1/forms/{id}/destinations/{did} — `enabled` and/or `mapping`
 * ONLY. Any other key → 422 naming it, before anything applies (§11: URL,
 * secret and pairing changes are dashboard-only). `enabled` maps to
 * `setDestinationEnabled`; `mapping` to a narrowed `updateDestination` call
 * that carries type + mapping alone — the service revalidates against the
 * working definition and refuses a type change, so nothing else can move.
 */
export async function PATCH(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "readwrite");
  if (gate instanceof Response) return gate;
  const { id, did } = await ctx.params;
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return problem(400, "Invalid body", "The request body must be JSON", gate.headers);
  }
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    return problem(400, "Invalid body", "The request body must be a JSON object", gate.headers);
  }
  const rejected = Object.keys(json).filter((key) => !PATCHABLE.has(key));
  if (rejected.length > 0) {
    return problem(
      422,
      "Validation failed",
      `The key${rejected.length === 1 ? "" : "s"} ${rejected.map((k) => `\`${k}\``).join(", ")} cannot be set here. Only \`enabled\` and \`mapping\` may be patched; URL, secret and pairing changes are dashboard-only`,
      gate.headers,
      { code: "key_not_allowed", keys: rejected },
    );
  }
  const parsed = patchDestinationBodySchema.safeParse(json);
  if (!parsed.success) return zodProblem(parsed.error, gate.headers);
  const { enabled, mapping } = parsed.data;
  if (enabled === undefined && mapping === undefined) {
    return problem(422, "Validation failed", "Pass `enabled` and/or `mapping`", gate.headers);
  }

  const actor = { type: "apiKey", id: gate.key.id } as const;
  if (mapping !== undefined) {
    const result = await updateDestination(actor, id, did, { type: "fennec", mapping });
    if ("error" in result) {
      if (result.error === "not_found") return problem(404, "Not found", DESTINATION_NOT_FOUND, gate.headers);
      return problem(422, "Validation failed", mappingErrorDetail(result.error), gate.headers, {
        code: result.error,
      });
    }
  }
  if (enabled !== undefined) {
    const result = await setDestinationEnabled(actor, id, did, enabled);
    if ("error" in result) return problem(404, "Not found", DESTINATION_NOT_FOUND, gate.headers);
  }
  return Response.json({ ok: true }, { headers: gate.headers });
}
