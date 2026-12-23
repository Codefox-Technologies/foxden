"use server";

import { revalidatePath } from "next/cache";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { makeLead } from "@/lib/destinations/leads";
import { setFennecLeads } from "@/lib/destinations/service";
import { humanError } from "@/lib/destinations/words";

/** Responses to this form become leads by themselves (`every`), or only when a person asks (`asked`). */
export async function setLeadsAction(formId: string, when: "every" | "asked"): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/destinations`);
  const result = await setFennecLeads({ type: "user", id: user.id }, formId, when === "every" ? "every" : "asked");
  if ("error" in result) return { error: humanError(result.error) };
  revalidatePath(`/forms/${formId}`, "layout");
  return {};
}

/** The response page's Make a lead. */
export async function makeLeadAction(formId: string, responseId: string): Promise<{ already?: boolean; error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/responses/${responseId}`);
  const result = await makeLead({ type: "user", id: user.id }, formId, responseId);
  revalidatePath(`/forms/${formId}`, "layout");
  return "error" in result ? { error: result.reason ?? humanError(result.error) } : { already: result.already };
}
