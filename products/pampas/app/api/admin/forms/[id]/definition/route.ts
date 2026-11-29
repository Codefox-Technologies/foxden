import { eq } from "drizzle-orm";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { getBuilderSnapshot } from "@/lib/forms/admin";
import { updateWorkingDefinition } from "@/lib/forms/service";
import { jsonError } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";

/** One `form.definition_update` per person per form inside this window of autosaves. */
const AUTOSAVE_AUDIT_WINDOW_MS = 15 * 60_000;

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const snapshot = await getBuilderSnapshot(id);
  return snapshot ? Response.json(snapshot) : jsonError("not_found", 404);
}

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const body = await readJson<{ definition: unknown; revision: number }>(req, 2 * 1024 * 1024);
  if (!body.ok) return jsonError(body.error === "payload_too_large" ? "payload_too_large" : "invalid_body", 400);
  if (typeof body.value?.revision !== "number") return jsonError("invalid_body", 400);
  // The builder autosaves every ~600 ms of typing: one Activity row per person per form per sitting, not per keystroke.
  const result = await updateWorkingDefinition(
    id,
    { definition: body.value.definition, revision: body.value.revision },
    { type: "user", id: user.id },
    { coalesceAuditMs: AUTOSAVE_AUDIT_WINDOW_MS },
  );
  if (!result.ok) {
    switch (result.code) {
      case "definition_invalid":
        return Response.json({ code: "definition_invalid", issues: result.issues }, { status: 422 });
      case "too_large": // unreachable via this route — readJson's raw-body cap refuses first
        return jsonError("payload_too_large", 400);
      case "revision_conflict": {
        // the service reports the conflict; the 409 payload still carries the current revision
        const [cur] = await db.select({ revision: forms.definitionRevision }).from(forms).where(eq(forms.id, id)).limit(1);
        if (cur) return Response.json({ code: "revision_conflict", revision: cur.revision }, { status: 409 });
        return jsonError("not_found", 404); // deleted underneath the conflict probe
      }
      case "form_not_found":
        return jsonError("not_found", 404);
    }
  }
  return Response.json({ revision: result.revision, cssReport: result.cssReport });
}
