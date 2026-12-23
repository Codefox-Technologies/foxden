"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { captureFromLinkedin } from "@/modules/integrations/lusha/capture";

/** All fields untrusted and capped in captureFromLinkedin; only `url` is trusted for identity. */
export interface CapturePayload {
  url: string;
  name?: string;
  photoUrl?: string;
  photoSource?: "linkedin" | "apollo";
  firstName?: string;
  lastName?: string;
  jobTitle?: string;
  company?: string;
  location?: string;
  headline?: string;
  about?: string;
}

export interface CaptureState {
  status?: "ok" | "exists" | "error";
  message?: string;
  leadId?: string;
  contactId?: string;
}

/** The acting rep owns the lead and its enrichment spend. An already-known person returns "exists". */
export async function captureLinkedinAction(
  payload: CapturePayload,
  _prev: CaptureState,
  _formData: FormData,
): Promise<CaptureState> {
  const user = await requireUser();
  const res = await captureFromLinkedin({ ...payload, actorUserId: user.id });
  if (!res.ok) {
    return {
      status: "error",
      message:
        res.reason === "invalid_url"
          ? "That doesn't look like a LinkedIn profile URL (linkedin.com/in/…)."
          : "No default pipeline configured (run npm run db:bootstrap).",
    };
  }
  if (res.alreadyExisted) {
    const filledNote =
      res.filled.length > 0 ? ` Filled ${res.filled.join(", ")} from LinkedIn.` : "";
    // An identifier another contact holds is dropped rather than saved, so say which. The page binds the whole
    // decoded profile into this action, so email and phone can be in the patch though `CapturePayload` does
    // not name them.
    const conflictNote = res.conflicted?.length
      ? ` Not saved: ${res.conflicted.join(", ")}; already on another contact.`
      : "";
    return {
      status: "exists",
      message: `This person is already in your CRM; no duplicate, no credits spent.${filledNote}${conflictNote}`,
      contactId: res.contactId,
    };
  }
  revalidatePath("/leads");
  // In the instance's word for a lead: the catalogue a request loads is renamed.
  const t = await getTranslations("leads.capture");
  const credits = res.creditsCharged
    ? ` · ${res.creditsCharged} credit${res.creditsCharged === 1 ? "" : "s"}`
    : "";
  const dnc = res.doNotCall ? " · ⚠ Do Not Call" : "";
  const message = res.enriched
    ? res.filled.length > 0
      ? t("createdEnriched", { fields: res.filled.join(", "), credits, dnc })
      : t("createdNothingNew", { credits })
    : res.enrichNote === "not_configured"
      ? t("created")
      : t("createdNotEnriched");
  return { status: "ok", message, leadId: res.leadId, contactId: res.contactId };
}
