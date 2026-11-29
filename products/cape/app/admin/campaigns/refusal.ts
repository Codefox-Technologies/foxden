import { CAMPAIGN_CONFLICT_WORDS, type CampaignConflict } from "@/lib/campaigns/types";
import { ApiError, errorMessage } from "../ui";

/** Stage 8b-2: a refusal from the campaign and outcome-set routes as one plain sentence — the 409's own words where it sends
 * them (`leads_in_flight` names its count), else `CAMPAIGN_CONFLICT_WORDS`. */
export function refusalWords(error: unknown): string {
  if (error instanceof ApiError && error.status === 409) {
    if (typeof error.body.message === "string") return error.body.message;
    return CAMPAIGN_CONFLICT_WORDS[error.code as CampaignConflict] ?? error.message;
  }
  if (error instanceof ApiError && error.status === 404) return "It isn’t there any more. Reload the page.";
  return errorMessage(error);
}
