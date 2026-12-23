import NextLink from "next/link";
import { Alert } from "@/packages/brand/react/Notice";
import { StarterMark, StarterSteps } from "@/components/journeys/StarterCards";
import { listTopics } from "@/lib/audience/topics";
import { getDb } from "@/lib/db/client";
import { isStarter, STARTER_IDS, STARTER_WORDS } from "@/lib/journeys/starters";
import { JOURNEY_COPY } from "@/lib/journeys/words";
import { listSenders } from "@/lib/mail/senders";
import { createJourneyAction } from "./actions";
import { createJourneyInPlanAction } from "@/app/(app)/plans/in-plan-actions";
import { NewJourneyForm } from "./NewJourneyForm";
import { UrlDrawer } from "@/components/shell/UrlDrawer";

export async function NewJourney({ asked, plan, closeHref }: { asked: string; plan: string | null; closeHref: string }) {
  const chosen = isStarter(asked) ? asked : "welcome";
  const db = getDb();
  const [all, senders] = await Promise.all([listTopics(db), listSenders(db)]);
  const topics = all.filter((t) => !t.archivedAt);
  // A sender by its name; its address only where two share a name.
  const open = senders.filter((s) => !s.archivedAt);
  return (
    <UrlDrawer title="New journey" closeHref={closeHref}>
        {topics.length === 0 ? (
          <Alert tone="warning" action={<NextLink href="/topics">Topics</NextLink>}>
            {JOURNEY_COPY.noTopic}
          </Alert>
        ) : null}
        <NewJourneyForm
          action={plan ? createJourneyInPlanAction.bind(null, plan) : createJourneyAction}
          chosen={chosen}
          starters={STARTER_IDS.map((id) => ({ id, name: STARTER_WORDS[id].name, about: STARTER_WORDS[id].about, mark: <StarterMark starter={id} />, steps: <StarterSteps starter={id} /> }))}
          topics={topics.map((t) => ({ id: t.id, name: t.name }))}
          defaultTopic={[...topics].sort((a, b) => b.subscribed - a.subscribed)[0]?.id ?? null}
          senders={open.map((s) => ({ id: s.id, label: open.filter((o) => o.name === s.name).length > 1 ? `${s.name}, ${s.email}` : s.name, email: s.email, isDefault: s.isDefault }))}
        />
    </UrlDrawer>
  );
}
