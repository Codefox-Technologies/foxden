import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { Chip } from "@/packages/brand/react/controls";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { RowActions } from "@/packages/brand/react/RowActions";
import { AddThing } from "@/components/plans/AddThing";
import { NewInPlan } from "@/components/plans/NewInPlan";
import { PlanDialog } from "@/components/plans/PlanForm";
import { PlanTimeline } from "@/components/plans/PlanTimeline";
import "@/components/plans/plans.css";
import "@/components/review/review.css";
import { AskThumb } from "@/components/review/Thumbs";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { planOwners, thingChoices } from "@/lib/plans/choices";
import { listPlanItems } from "@/lib/plans/items";
import { getPlan, mayChangePlan } from "@/lib/plans/plans";
import { readPlanResults } from "@/lib/plans/results";
import { broughtLine, daysWords, goalKindsFor, KIND_WORDS, NEW_IN_PLAN, PLAN_OBJECT_KINDS, PLANS_COPY, REVENUE_GOAL_HIDDEN, sequenceLine } from "@/lib/plans/words";
import { moneyList, moneyWords } from "@/lib/revenue/money";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { addToPlanAction, archivePlanAction, removeFromPlanAction, updatePlanAction } from "../actions";

export const metadata: Metadata = { title: "Campaign" };
export const dynamic = "force-dynamic";

const W = PLANS_COPY.record;
/** A thing whose day has come reads as done when it went out, and as missed when it failed or was called off. */
const PLAN_THING_TONE: Readonly<Record<string, "success" | "danger">> = { sent: "success", live: "success", published: "success", on: "success", failed: "danger", cancelled: "danger" };
/** A thing that has not gone out yet cannot have brought anything, so its row says nothing of it. */
const NOT_OUT = new Set(["draft", "waiting", "scheduled", "paused"]);
/** A sequence that was never started has reached nobody; a paused one may already have its replies. */
const notOut = (it: { kind: string; state: string }) => (it.kind === "sequence" ? it.state === "draft" : NOT_OUT.has(it.state));
const F = W.figures;
const units = (minor: number | null): string => (minor === null ? "" : String(minor / 100));

/**
 * Money (deals, revenue, cost, budget) is drawn only for a viewer who may see revenue. Adding or removing a
 * thing never sends, releases or holds it.
 */
export default async function PlanPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const plan = await getPlan(db, id);
  if ("error" in plan) notFound();
  const money = await mayReadRevenue(db, user);
  const [items, results, choices, people] = await Promise.all([
    listPlanItems(db, plan.id),
    readPlanResults(db, plan, { money }),
    thingChoices(db, plan.id),
    planOwners(db),
  ]);
  const owner = people.find((p) => p.id === plan.ownerId);
  const live = !plan.archivedAt;
  const may = live && mayChangePlan(user, plan);
  const thisYear = results.thisYear;
  const goal = results.goal;
  const goalHidden = goal?.kind === "revenue" && !money;
  const headline = goalHidden ? REVENUE_GOAL_HIDDEN : (goal?.line ?? "");
  const lead = goal ? headline : plan.brief.trim() || undefined;
  const byThing = new Map(results.items.map((r) => [`${r.kind}:${r.id}`, r]));
  const goalKinds = goalKindsFor(money, plan.goalKind);
  const withPlan = (href: string) => `${href}${href.includes("?") ? "&" : "?"}plan=${encodeURIComponent(plan.id)}`;

  const actions = may ? (
    <>
      <PlanDialog
        action={updatePlanAction.bind(null, plan.id, plan.version)}
        start={{
          name: plan.name,
          brief: plan.brief,
          goalKind: goalKinds.length ? plan.goalKind : "none",
          // A revenue target is money: never in the page of a viewer who may not see it (the form's props reach the browser).
          goalTarget: plan.goalTarget === null || !goalKinds.length ? "" : plan.goalKind === "revenue" ? units(plan.goalTarget) : String(plan.goalTarget),
          startsOn: plan.startsOn ?? "",
          endsOn: plan.endsOn ?? "",
          ownerId: plan.ownerId ?? "",
          budget: money ? units(plan.budgetMinor) : "",
          currency: money ? (plan.currency ?? "") : "",
        }}
        owners={people}
        goalKinds={goalKinds}
        money={money}
      />
      <RowActions label={W.actionsFor(plan.name)} size="xs" actions={[{ label: W.archive, icon: <Icon name="archive" />, tone: "danger", confirm: W.archiveConfirm, run: archivePlanAction.bind(null, plan.id, plan.version), done: W.archived }]} />
    </>
  ) : undefined;

  const out = items.some((it) => it.exists && !notOut(it));
  const counted = results.figures.people + results.figures.signups + results.figures.visits + results.figures.replies + results.figures.meetings + results.byTag.people > 0;
  const moneyIn = Boolean(results.money && (results.money.deals || results.money.credited.length || results.money.cost.length));
  const how = out || counted || moneyIn;
  const figures = [
    { label: F.people, value: results.figures.people.toLocaleString("en-GB"), figure: true },
    { label: F.signups, value: results.figures.signups.toLocaleString("en-GB"), figure: true },
    { label: F.visits, value: results.figures.visits.toLocaleString("en-GB"), figure: true },
    ...(results.figures.replies || results.figures.meetings || items.some((it) => it.kind === "sequence")
      ? [
          { label: F.replies, value: results.figures.replies.toLocaleString("en-GB"), figure: true },
          { label: F.meetings, value: results.figures.meetings.toLocaleString("en-GB"), figure: true },
        ]
      : []),
    ...(results.money
      ? [
          { label: F.deals, value: results.money.deals.toLocaleString("en-GB"), figure: true },
          { label: F.credited, value: results.money.credited.length ? moneyList(results.money.credited) : "0", figure: true },
          { label: F.cost, value: results.money.cost.length ? moneyList(results.money.cost) : "0", figure: true },
        ]
      : []),
  ];

  const thingMoney = (key: string): string | null => {
    const m = byThing.get(key)?.money;
    if (!m) return null;
    const parts = [m.credited.length ? `${moneyList(m.credited)} credited` : null, m.cost.length ? `${moneyList(m.cost)} spent` : null].filter(Boolean);
    return parts.length ? parts.join(", ") : null;
  };

  return (
    <>
      <PageHead
        composition="record"
        back={{ href: "/plans", label: PLANS_COPY.list.title }}
        title={plan.name}
        description={lead}
        actions={actions}
        band={goal && goal.current !== null && !goalHidden ? <Meter value={Math.max(0, Math.min(goal.current, goal.target))} max={goal.target} tone="accent" label={headline} aria-valuetext={headline} inline className="growth-plan-meter" style={{ ["--growth-goal-length" as string]: headline.length }} /> : undefined}
      />
      <PageBody className="growth-plan-body">
        {!live ? <Alert tone="info">{W.archivedNote}</Alert> : null}
        <FactsStrip
          className="growth-plan-facts"
          items={[
            { label: PLANS_COPY.list.columns.days, value: daysWords(plan.startsOn, plan.endsOn, thisYear) },
            { label: PLANS_COPY.list.columns.owner, value: owner ? owner.name || owner.email : PLANS_COPY.list.nobody },
            { label: W.tagLabel, value: plan.slug, mono: true },
            ...(results.money ? [{ label: F.budget, value: results.money.budget ? moneyWords(results.money.budget) : W.noBudget }] : []),
          ]}
        />
        {plan.brief && lead !== plan.brief.trim() ? <p className="growth-plan-brief">{plan.brief}</p> : null}

        {how ? (
          <section className="growth-stack" aria-labelledby="plan-how">
            <SectionHead id="plan-how" title={W.how} />
            <FactsStrip items={figures} className="growth-plan-facts" />
            <div className="growth-stack-tight growth-plan-notes">
              {results.byTag.people ? <p className="growth-muted">{W.byTag(results.byTag.people)}</p> : null}
              <p className="growth-muted">{results.honesty}</p>
              {results.noMoney ? <p className="growth-muted">{results.noMoney}</p> : null}
            </div>
          </section>
        ) : null}

        <section className="growth-stack" aria-labelledby="plan-in-it">
          <SectionHead id="plan-in-it" title={W.inIt} count={items.length} />
          {may ? (
            <div className="growth-plan-adding">
              <AddThing
                action={addToPlanAction.bind(null, plan.id)}
                options={choices.map((c) => ({ value: `${c.kind}:${c.id}`, label: c.name || KIND_WORDS[c.kind].label, hint: KIND_WORDS[c.kind].label, ...(c.inPlan ? { disabledReason: W.inPlan(c.inPlan) } : {}) }))}
                words={{ label: W.add, placeholder: W.addPlaceholder, none: W.addNone, button: W.addButton }}
              />
              <NewInPlan label={W.newButton} menuLabel={W.makeNew} items={PLAN_OBJECT_KINDS.map((kind) => ({ href: withPlan(NEW_IN_PLAN[kind]), label: KIND_WORDS[kind].label }))} />
            </div>
          ) : null}
          {items.length ? (
            <PlanTimeline
              label={W.inIt}
              now={new Date().toISOString()}
              undated={W.noDay}
              events={[...items]
                .sort((a, b) => (a.at && b.at ? a.at.getTime() - b.at.getTime() : a.at ? -1 : b.at ? 1 : 0))
                .map((it) => {
                  const key = `${it.kind}:${it.id}`;
                  const name = it.name || KIND_WORDS[it.kind].label;
                  const r = byThing.get(key);
                  // A sequence leaves no touch: its replies and meetings, as Outreach counts them.
                  const brought = !r || notOut(it) ? "" : it.kind === "sequence" ? sequenceLine(r.figures) : broughtLine({ signups: r.figures.signups, people: r.figures.people, ...(r.money ? { deals: r.money.deals } : {}) });
                  const spent = thingMoney(key);
                  return {
                    key,
                    at: it.at ? it.at.toISOString() : null,
                    tone: it.exists ? PLAN_THING_TONE[it.state] : undefined,
                    title: it.exists ? (
                      <Link asChild>
                        <NextLink href={it.href}>{name}</NextLink>
                      </Link>
                    ) : (
                      name
                    ),
                    children: (
                      <span className="growth-plan-thing">
                        <span className="growth-plan-thumb">
                          <AskThumb kind={it.kind} picture={it.picture} />
                        </span>
                        <span className="growth-stack-tight">
                          <span className="growth-chips">
                            <span className="growth-muted">{it.exists ? KIND_WORDS[it.kind].label : W.gone}</span>
                            <Chip size="sm" tone="quiet">
                              {it.stateWords}
                            </Chip>
                          </span>
                          {brought ? <span>{brought}</span> : null}
                          {spent ? <span className="growth-muted">{spent}</span> : null}
                        </span>
                      </span>
                    ),
                    ...(may ? { actionsLabel: W.actionsFor(name), actions: [{ label: W.remove, icon: <Icon name="x" />, tone: "danger" as const, confirm: W.removeConfirm(name), run: removeFromPlanAction.bind(null, plan.id, it.kind, it.id), done: W.removed }] } : {}),
                  };
                })}
            />
          ) : (
            <p className="growth-muted">{W.inItEmpty}</p>
          )}
        </section>
      </PageBody>
    </>
  );
}
