import type { DbOrTx } from "@/lib/db/client";
import type { MatchKind } from "./activity/match";
import { liveModel, scoringOn } from "./live";
import type { ScoreModel } from "./model";

/** It says how a person stops it, clearly and apart (GDPR Article 21(4)). Null while scoring is off. */

const KIND_PHRASE: Record<MatchKind, string> = {
  email_open: "opening our emails",
  email_click: "clicking the links in them",
  signup: "signing up on our forms",
  form_answer: "what you answer on our forms",
  guide: "the guides you ask for or download",
  survey_answer: "your answers to our surveys",
  unsubscribed: "unsubscribing",
  page_view: "the pages of our website you view, once your browser is remembered and connected to you",
  site_event: "what you do on our website, once your browser is remembered and connected to you",
  outreach_reply: "replying to an email one of us wrote to you",
  outreach_click: "clicking the links in an email one of us wrote to you",
};

const list = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

export async function scoringPrivacyParagraph(dbx: DbOrTx): Promise<string | null> {
  const live = await liveModel(dbx);
  return scoringOn(live) ? scoringPrivacyWords(live!.model) : null;
}

export function scoringPrivacyWords(model: ScoreModel): string {
  const kinds = [...new Set(model.rules.map((r) => r.match.kind))];
  const fade = model.half_life_days === null ? "" : ` Points lose half their value every ${model.half_life_days} days.`;
  const crm = model.to_fennec ? " Your score is also shown on your record in our customer relationship system." : "";
  return (
    `If you are on our mailing list, we give points for ${list(kinds.map((k) => KIND_PHRASE[k]))}, to see who is most interested in what we offer. ` +
    `Our staff can also add or take away points by hand, with a reason.${fade}${crm} ` +
    "A score never sends you anything by itself. You can ask us to stop at any time, free, through the preferences link in any of our emails: Stop scoring my activity. Your points are then deleted."
  );
}
