"use server";

import { briefResponse, type BriefResult } from "@/lib/ai/brief";
import { attachBriefToFennec, type AttachBriefResult as SharedAttachBriefResult } from "@/lib/ai/brief-fennec";
import { writeAudit } from "@/lib/audit/write";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";

const responsePath = (formId: string, responseId: string) => `/forms/${formId}/responses/${responseId}`;

export async function briefResponseAction(
  formId: string,
  responseId: string,
  force = false,
): Promise<BriefResult> {
  const user = await requirePageUser(responsePath(formId, responseId));
  try {
    const result = await briefResponse(formId, responseId, { force, externalUserId: user.id });
    if (result.status === "ready") {
      await writeAudit(db, {
        actor: { type: "user", id: user.id },
        action: "ai.brief",
        targetType: "response",
        targetId: responseId,
        meta: { dropped: result.dropped, cached: result.cached },
      });
    }
    return result;
  } catch {
    return { status: "unavailable", reason: "request_failed" };
  }
}

export type AttachBriefResult = SharedAttachBriefResult;

export async function attachBriefToFennecAction(
  formId: string,
  responseId: string,
): Promise<AttachBriefResult> {
  const user = await requirePageUser(responsePath(formId, responseId));
  // The shared path (MCP's attach_brief_to_fennec calls it too).
  return attachBriefToFennec(formId, responseId, { type: "user", id: user.id }, { externalUserId: user.id });
}
