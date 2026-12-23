import type { Metadata } from "next";
import NextLink from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FluidStackBar } from "@/packages/brand/react/FluidCharts";
import { Link } from "@/packages/brand/react/Link";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { RulesEditor } from "@/components/scoring/RulesEditor";
import { SetUpScoring } from "@/components/scoring/ScoresControls";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { peopleCounts, peopleFigures } from "@/lib/audience/head";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { linked } from "@/lib/fennec/state";
import { waitingForPeople } from "@/lib/outward/registry";
import { matchRefs } from "@/lib/scoring/activity/match";
import { scoreFigures } from "@/lib/scoring/figures";
import { activityLists } from "@/lib/scoring/lists";
import { namesForMatches } from "@/lib/scoring/names";
import { checkScoreRules, defaultRescore, scoringOn, scoringRows } from "@/lib/scoring/rules";
import { STARTERS } from "@/lib/scoring/starters";
import { progressWords, SCORES_COPY, THRESHOLD_TONE } from "@/lib/scoring/words";
import "@/components/audience/audience.css";

export const metadata: Metadata = { title: "Scores" };
export const dynamic = "force-dynamic";

export default async function ScoresPage() {
  const user = await requirePageUser();
  const db = getDb();
  const manage = canManage(user);
  const [{ live, draft }, waiting, people] = await Promise.all([scoringRows(db), waitingForPeople(db, user, "score_rules"), peopleFigures(db)]);
  const counts = peopleCounts(people);
  const shown = draft ?? live;
  if (!shown) {
    return (
      <>
        <PageHead counts={counts} title={SCORES_COPY.title} description={SCORES_COPY.line} />
        <PageBody>
          <EmptyState headingLevel={2} title={SCORES_COPY.emptyTitle} hint={SCORES_COPY.emptyHint} action={manage ? <SetUpScoring starter={STARTERS[0]!.key} /> : undefined}>
            {manage ? <p className="growth-muted">Starts from &ldquo;{STARTERS[0]!.name}&rdquo;: {STARTERS[0]!.line}</p> : <p className="growth-muted">{SCORES_COPY.notManager}</p>}
          </EmptyState>
        </PageBody>
      </>
    );
  }
  const on = scoringOn(live);
  const model = shown.model;
  const [problems, names, lists, figures] = await Promise.all([
    checkScoreRules(db, model),
    namesForMatches(db, model.rules.flatMap((r) => matchRefs(r.match))),
    activityLists(db),
    live && on ? scoreFigures(db, live.model) : null,
  ]);
  const scored = figures ? Object.values(figures.perThreshold).reduce((a, b) => a + b, 0) + figures.below : 0;
  const thresholds = live?.model.thresholds ?? [];
  return (
    <RulesEditor
      // A version just published (or turned off) is another set of rules: the editor starts again from it.
      key={live?.version ?? 0}
      counts={counts}
      turnOff={manage && live && on ? scored : null}
      model={model}
      liveModel={live?.model ?? null}
      version={draft?.version ?? (live ? live.version + 1 : 1)}
      revision={draft?.revision ?? null}
      live={live?.version ?? null}
      hasDraft={!!draft}
      waiting={!!draft?.askedAt}
      problems={problems}
      names={names}
      lists={lists}
      manage={manage}
      fennecLinked={linked()}
      firstRescore={defaultRescore(!!live)}
    >
      <WaitingForYou items={waiting} />
      {live && !on ? <Alert tone="info">{live.clear ? SCORES_COPY.offCleared : SCORES_COPY.off}</Alert> : null}
      {live?.progress ? (
        <Alert tone="info" title={progressWords(live.progress)}>
          <Progress value={live.progress.done} max={Math.max(1, live.progress.total)} indeterminate={!live.progress.total} label={progressWords(live.progress)} />
        </Alert>
      ) : null}
      {figures && thresholds.length ? (
        <section className="growth-score-spread" aria-label="Everyone, by threshold">
          <FluidStackBar
            emptyLabel="Nobody has a score yet."
            parts={[
              { key: "below", label: `Below ${thresholds[0]!.name}`, value: figures.below, tone: "neutral" },
              ...thresholds.map((t) => ({ key: t.id, label: t.name, value: figures.perThreshold[t.id] ?? 0, tone: THRESHOLD_TONE[t.tone] })),
            ]}
          />
          <p className="growth-muted growth-small">
            {figures.none ? `${SCORES_COPY.noPoints(figures.none, figures.none + scored)} ` : null}
            <Link asChild>
              <NextLink href="/contacts?sort=score">See everyone by score</NextLink>
            </Link>
          </p>
        </section>
      ) : null}
    </RulesEditor>
  );
}
