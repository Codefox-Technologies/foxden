"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { captureFromLinkedin } from "@/modules/integrations/lusha/capture";

/** The scraped profile the extension hands over (all fields untrusted; capped
 * server-side in captureFromLinkedin). Only `url` is trusted for identity. */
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

/**
 * Capture the scraped LinkedIn profile (bound from the page) into the CRM as an
 * enriched, owned lead. Session-authenticated — the acting rep owns the lead and
 * its enrichment spend. Dedups first: an already-known person returns "exists".
 */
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
    // An identifier another contact already holds is dropped rather than saved.
    // Say which, or "Filled …" reads as the whole story and the rep never learns
    // the email/phone didn't land. Reachable despite `CapturePayload` naming no
    // email/phone: the page hands the form the whole decoded profile (page.tsx →
    // decodeCapturePayload, which parses `email`/`phone` off the extension's `d=`)
    // and binds THAT object into this action, so both can be in the patch.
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
