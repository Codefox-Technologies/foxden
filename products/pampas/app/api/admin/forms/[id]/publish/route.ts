import { eq } from "drizzle-orm";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import {
  DRAFT_CHANGED_MESSAGE,
  DraftChanged,
  getPublishPreview,
  publishForm,
  RetentionInvalid,
  RetentionRequired,
  type RetentionChoice,
} from "@/lib/forms/publish";
import { PublicFormsOff } from "@/lib/forms/public-forms";
import { DefinitionInvalid } from "@/lib/forms/service";
import { jsonError } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const body = await readJson<{ mode?: unknown; retention?: RetentionChoice; revision?: unknown }>(req, 1_000);
  if (!body.ok) {
    return jsonError(body.error === "payload_too_large" ? "payload_too_large" : "invalid_body", 400);
  }
  if (body.value?.mode !== "validate" && body.value?.mode !== "publish") {
    return jsonError("invalid_body", 400);
  }

  if (body.value.mode === "validate") {
    try {
      const preview = await getPublishPreview(id);
      return preview
        ? Response.json({ ok: true, ...preview })
        : jsonError("not_found", 404);
    } catch (error) {
      if (error instanceof DefinitionInvalid) return Response.json({ issues: error.issues });
      throw error;
    }
  }

  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return jsonError("not_found", 404);
  const { retention, revision } = body.value;
  if (revision !== undefined && (typeof revision !== "number" || !Number.isInteger(revision))) {
    return jsonError("invalid_body", 400);
  }
  try {
    return Response.json(await publishForm(
      id,
      { type: "user", id: user.id },
      { ...(retention === undefined ? {} : { retention }), ...(revision === undefined ? {} : { revision }) },
    ));
  } catch (error) {
    if (error instanceof PublicFormsOff) return Response.json({ code: "public_forms_off", message: error.message }, { status: 403 });
    if (error instanceof DraftChanged) {
      return Response.json({ code: "draft_changed", message: DRAFT_CHANGED_MESSAGE }, { status: 409 });
    }
    if (error instanceof RetentionRequired) return jsonError("retention_required", 422);
    if (error instanceof RetentionInvalid) return jsonError("retention_invalid", 422);
    if (error instanceof DefinitionInvalid) {
      return Response.json(
        { code: "definition_invalid", issues: error.issues },
        { status: 422 },
      );
    }
    throw error;
  }
}
