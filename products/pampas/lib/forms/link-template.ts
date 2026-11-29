import { eq } from "drizzle-orm";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { linkTemplateError } from "@/lib/recipients/service";

export type SetLinkTemplateOutcome = "saved" | "not_found" | "template_invalid" | "origin_not_allowed";

/**
 * Set (or, with null, clear) a form's respondentLinkTemplate — the dashboard's
 * Share → "Respondent link template" save and the MCP tool share this one
 * path. The template is checked against the form's allowed origins inside the
 * same row lock that writes it, and every other settings key survives the
 * change (merge, never replace). Audited as `form.link_template`.
 */
export async function setRespondentLinkTemplate(
  formId: string,
  actor: Actor,
  template: string | null,
  auditMeta: Record<string, string> = {},
): Promise<SetLinkTemplateOutcome> {
  const trimmed = template?.trim() || null;
  return db.transaction(async (tx) => {
    const [form] = await tx
      .select({ settings: forms.settings, allowedOrigins: forms.allowedOrigins })
      .from(forms)
      .where(eq(forms.id, formId))
      .for("update");
    if (!form) return "not_found" as const;

    if (trimmed !== null) {
      const invalid = linkTemplateError(trimmed, form.allowedOrigins);
      if (invalid) return invalid;
    }

    const { respondentLinkTemplate: _previous, ...rest } = form.settings;
    const settings = trimmed === null ? rest : { ...rest, respondentLinkTemplate: trimmed };
    await tx.update(forms).set({ settings, updatedAt: new Date() }).where(eq(forms.id, formId));
    await writeAudit(tx, {
      actor,
      action: "form.link_template",
      targetType: "form",
      targetId: formId,
      meta: { formId, ...auditMeta },
    });
    return "saved" as const;
  });
}
