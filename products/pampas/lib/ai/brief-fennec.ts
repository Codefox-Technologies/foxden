import { and, eq, inArray, isNull } from "drizzle-orm";
import { briefResponse } from "@/lib/ai/brief";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { answers, destinations, forms, formVersions, responses } from "@/lib/db/schema";
import { deliverFennecNote } from "@/lib/destinations/fennec";
import { defaultFennecMapping } from "@/lib/destinations/fennec-fields";

export type AttachBriefResult = { ok: true } | { ok: false; reason: string };

/**
 * A response's Brief, attached to Fennec as a note on the lead it filed: the brief (cached, or one AI call), the
 * form's enabled Fennec destination's mapping (or the default one), one post to Fennec, one `ai.brief.attach` row.
 * The response page's "Attach to Fennec" and MCP's attach_brief_to_fennec go through this one function. Every
 * failure is a reason, never a throw.
 */
export async function attachBriefToFennec(
  formId: string,
  responseId: string,
  actor: Actor,
  opts: { externalUserId?: string; auditMeta?: Record<string, string | number | boolean | null> } = {},
): Promise<AttachBriefResult> {
  try {
    const brief = await briefResponse(formId, responseId, { externalUserId: opts.externalUserId });
    if (brief.status !== "ready") return { ok: false, reason: "brief_unavailable" };

    const [row] = await db.select({ form: forms, response: responses, definition: formVersions.definition })
      .from(responses)
      .innerJoin(forms, eq(forms.id, responses.formId))
      .innerJoin(formVersions, eq(formVersions.id, responses.versionId))
      .where(and(
        eq(responses.id, responseId),
        eq(responses.formId, formId),
        inArray(responses.status, ["submitted", "edited"]),
        isNull(responses.deletedAt),
      ))
      .limit(1);
    if (!row) return { ok: false, reason: "response_not_submitted" };

    const [answerRows, destinationRows] = await Promise.all([
      db.select().from(answers).where(and(eq(answers.formId, formId), eq(answers.responseId, responseId))),
      db.select({ config: destinations.config }).from(destinations)
        .where(and(eq(destinations.formId, formId), eq(destinations.type, "fennec"), eq(destinations.enabled, true)))
        .limit(1),
    ]);
    const configured = destinationRows[0]?.config;
    const config = configured?.type === "fennec"
      ? configured
      : { type: "fennec" as const, mapping: defaultFennecMapping(row.definition.fields) };

    const outcome = await deliverFennecNote({
      form: row.form,
      response: row.response,
      definition: row.definition,
      answers: answerRows.map((answer) => ({
        fieldId: answer.fieldId,
        fieldKey: answer.fieldKey,
        value: answer.value,
        text: answer.text,
      })),
    }, config, brief.markdown);
    if (outcome.detail.statusCode === undefined) throw new Error("fennec status missing");
    await writeAudit(db, {
      actor,
      action: "ai.brief.attach",
      targetType: "response",
      targetId: responseId,
      meta: { cached: brief.cached, fennecStatus: outcome.detail.statusCode, ...opts.auditMeta },
    });
    return { ok: true };
  } catch {
    return { ok: false, reason: "attach_failed" };
  }
}
