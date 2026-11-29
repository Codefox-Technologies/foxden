"use server";

import { requirePageUser } from "@/lib/auth/require-page-user";
import { writeAudit } from "@/lib/audit/write";
import { summariseResponses, type SummariseResult } from "@/lib/ai/summarise";
import { db } from "@/lib/db/client";
import type { ResponseFilter } from "@/lib/responses/filter";

export async function summariseResponsesAction(
  formId: string,
  filter: ResponseFilter,
  force = false,
): Promise<SummariseResult> {
  const user = await requirePageUser(`/forms/${formId}/summary`);
  try {
    const result = await summariseResponses(formId, filter, { force, externalUserId: user.id });
    if (result.status === "ready") {
      await writeAudit(db, {
        actor: { type: "user", id: user.id },
        action: "ai.summarise",
        targetType: "form",
        targetId: formId,
        meta: { responses: result.responses, dropped: result.dropped, cached: result.cached },
      });
    }
    return result;
  } catch {
    return { status: "unavailable", reason: "request_failed" };
  }
}
