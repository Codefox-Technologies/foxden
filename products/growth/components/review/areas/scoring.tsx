import { Icon } from "@/packages/brand/react/icons";
import { VersionDiff } from "@/packages/brand/react/VersionDiff";
import { canManage } from "@/lib/auth/require";
import { matchRefs } from "@/lib/scoring/activity/match";
import type { ScoreModel } from "@/lib/scoring/model";
import { namesForMatches } from "@/lib/scoring/names";
import { fingerprintOf, scoringRows, SEND_BACK_MAX } from "@/lib/scoring/rules";
import { ceilingWords, fadeWords, ruleWords } from "@/lib/scoring/words";
import { askPreview, previewWords } from "@/lib/scoring/preview";
import { answerScoreAskAction } from "@/app/(app)/scores/actions";
import { ReviewBody } from "../ReviewBody";
import type { Call } from "../types";
import type { AreaReviews } from "./index";

/** Release publishes exactly what the drawer drew (its fingerprint). A manager's, never an agent's. */

const form = (act: (prev: never, form: FormData) => Promise<unknown>): Call => ({ shape: "form", act: act as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} });

/** One paragraph per rule and per setting, so a version's change reads as lines added and removed. */
export function modelText(model: ScoreModel | null, names: Readonly<Record<string, string | undefined>>): string {
  if (!model) return "No rules.";
  return [
    ...model.rules.map((r) => ruleWords(r, names, model.groups)),
    ...model.thresholds.map((t) => `Threshold ${t.name} at ${t.points} (${t.tone === "hot" ? "hot" : "warm"})`),
    ...model.groups.map((g) => `Interest group ${g.name}`),
    fadeWords(model.half_life_days),
    ceilingWords(model.ceiling),
    model.to_fennec ? "Each person's score is shown in Customers." : "Scores are not shown in Customers.",
  ].join("\n\n");
}

export const scoringReviews: AreaReviews = {
  async score_rules(db, user, item) {
    const { live, draft } = await scoringRows(db);
    if (!draft?.askedAt || draft.id !== item.id) return null;
    const decide = user.kind !== "agent" && canManage(user);
    const names = await namesForMatches(db, [...(live?.model.rules ?? []), ...draft.model.rules].flatMap((r) => matchRefs(r.match)));
    const rescore = draft.rescoreDays ? `Scores the last ${draft.rescoreDays} days of what people did` : "Scores from now on";
    // The kept preview of exactly this draft, or one worked out meanwhile.
    const preview = await askPreview(db, draft.rescoreDays ?? 0);
    return {
      body: (
        <ReviewBody item={item} when={<>As soon as you release it. {rescore}.</>} facts={<>
            <li>
              <Icon name="gauge" size={14} />
              It changes who reaches each threshold, and so who a journey on the score starts for.
            </li></>} thing={
            <VersionDiff before={modelText(live?.model ?? null, names)} after={modelText(draft.model, names)} beforeLabel={live ? `Version ${live.version}` : "Nothing yet"} afterLabel={`Version ${draft.version}`} />}
          extra={<><h4 className="growth-review-parts-title">What releasing it does</h4><ul className="growth-review-facts" aria-label="What releasing it does">
            {preview.state === "ready" ? (
              previewWords(preview.preview).map((line) => (
                <li key={line}>
                  <Icon name="chart-no-axes-column" size={14} />
                  {line}
                </li>
              ))
            ) : (
              <li>
                <Icon name="hourglass" size={14} />
                Working out what releasing it does. Open it again in a minute.
              </li>
            )}
          </ul></>} />
      ),
      decision: decide
        ? {
            confirm: "The rules go live at once, for everyone's score.",
            blocked: null,
            release: form(answerScoreAskAction.bind(null, true, fingerprintOf(draft.model, draft.rescoreDays ?? 0))),
            done: { words: `Released. Version ${draft.version} is live.` },
            sendBack: form(answerScoreAskAction.bind(null, false, "")),
            sendBackDone: "Sent back. The rules stay as they are.",
            reason: true,
            reasonMax: SEND_BACK_MAX,
          }
        : null,
      readOnly: null,
    };
  },
};
