import "@/components/outbound/outbound.css";
import { NewSequenceForm } from "@/components/outbound/NewSequenceForm";
import { StarterPath, NEW_STARTERS } from "@/components/outbound/StarterTiles";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { isSequenceStarter, STARTER_WORDS, type SequenceStarter } from "@/lib/outbound/starters";
import { OUTREACH_COPY } from "@/lib/outbound/words";
import { createSequenceAction } from "./actions";
import { createSequenceInPlanAction } from "@/app/(app)/plans/in-plan-actions";

export function NewSequence({ asked, plan, closeHref }: { asked: string; plan: string | null; closeHref: string }) {
  const chosen = isSequenceStarter(asked) ? asked : "new_site_openings";
  // Warm follow-up is a journey's offer, so it shows only when a journey's step sent the person here.
  const shown: SequenceStarter[] = [...NEW_STARTERS, ...(chosen === "warm_follow_up" ? (["warm_follow_up"] as SequenceStarter[]) : []), "blank"];
  return (
    <UrlDrawer title="New sequence" closeHref={closeHref}>
        <NewSequenceForm
          action={plan ? createSequenceInPlanAction.bind(null, plan) : createSequenceAction}
          chosen={chosen}
          starters={shown.map((id) => ({
            id,
            name: id === "blank" ? OUTREACH_COPY.fromNothing : STARTER_WORDS[id].name,
            line: id === "blank" ? STARTER_WORDS.blank.line : STARTER_WORDS[id].line,
            path: <StarterPath starter={id} />,
          }))}
        />
    </UrlDrawer>
  );
}
