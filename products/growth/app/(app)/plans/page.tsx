import type { Metadata } from "next";
import NextLink from "next/link";
import { inArray } from "drizzle-orm";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { Pagination } from "@/packages/brand/react/Navigation";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { Count } from "@/packages/brand/react/ToolbarBand";
import { NewCampaign } from "@/components/plans/NewCampaign";
import { PlanTimeline } from "@/components/plans/PlanTimeline";
import "@/components/plans/plans.css";
import "@/components/review/review.css";
import { AskThumb } from "@/components/review/Thumbs";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { count } from "@/lib/audience/words";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { planOwners } from "@/lib/plans/choices";
import { listPlansItems } from "@/lib/plans/items";
import { countPlans, listPlans } from "@/lib/plans/plans";
import { daysWords, planGoalWords, PLANS_COPY } from "@/lib/plans/words";
import { mayReadRevenue } from "@/lib/revenue/revenue";

export const metadata: Metadata = { title: "Campaigns" };
export const dynamic = "force-dynamic";

const W = PLANS_COPY.list;
const PLAN_THUMBS = 5;
const PLANS_PAGE = 50;

export default async function PlansPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const sp = await searchParams;
  const archived = textParam(sp.show) === "archived";
  const at = Math.max(0, Math.floor(Number(textParam(sp.at)) || 0));
  const db = getDb();
  const [plans, total, money, people] = await Promise.all([listPlans(db, { archived, limit: PLANS_PAGE, offset: at, byDays: true }), countPlans(db, { archived }), mayReadRevenue(db, user), planOwners(db)]);
  const show = archived ? "archived" : undefined;
  const ownerIds = [...new Set(plans.map((p) => p.ownerId).filter((x): x is string => !!x))];
  const owners = new Map((ownerIds.length ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ownerIds)) : []).map((o) => [o.id, o.name || o.email]));
  const things = await listPlansItems(db, plans.filter((p) => p.things > 0).map((p) => p.id));
  const thisYear = new Date().getUTCFullYear();
  const newPlan = <NewCampaign user={user} money={money} people={people} />;
  return (
    <>
      <PageHead title={W.title} description={W.description} actions={total === 0 && !archived ? undefined : newPlan} />
      <PageBody>
        {total === 0 && !archived ? (
          <EmptyState headingLevel={2} title={W.emptyTitle} hint={W.emptyHint} action={newPlan} />
        ) : (
          <section className="growth-stack growth-plan-list" aria-label={W.title}>
            <div className="growth-plan-bar" role="group" aria-label="Which plans">
              <SegmentedLinks
                label="Show"
                size="sm"
                value={archived ? "archived" : "live"}
                href={(v) => (v === "archived" ? "/plans?show=archived" : "/plans")}
                options={[
                  { value: "live", label: W.live },
                  { value: "archived", label: W.archived },
                ]}
              />
              {total ? <Count>{count(total, "campaign", "campaigns")}</Count> : null}
            </div>
            {plans.length === 0 ? (
              <EmptyState headingLevel={2} filtered title={W.noArchived} hint={W.noArchivedHint} />
            ) : (
              <PlanTimeline
                label={W.title}
                days
                now={new Date().toISOString()}
                undated={daysWords(null, null)}
                events={plans.map((p) => ({
                  key: p.id,
                  at: p.startsOn ?? p.endsOn,
                  until: p.startsOn && p.endsOn ? p.endsOn : null,
                  title: (
                    <Link asChild>
                      <NextLink href={`/plans/${p.id}`}>{p.name}</NextLink>
                    </Link>
                  ),
                  by: p.ownerId ? owners.get(p.ownerId) : undefined,
                  children: (
                    <span className="growth-plan-row">
                      <span>{planGoalWords(p, money, thisYear) ?? W.noGoal}</span>
                      {(() => {
                        const here = (things.get(p.id) ?? []).filter((it) => it.exists);
                        const shown = here.filter((it) => it.picture).slice(0, PLAN_THUMBS);
                        const rest = here.length - shown.length;
                        return here.length ? (
                          <span className="growth-plan-row-things">
                            {shown.map((it) => (
                              <span className="growth-plan-thumb" key={`${it.kind}:${it.id}`} title={it.name}>
                                <AskThumb kind={it.kind} picture={it.picture} />
                              </span>
                            ))}
                            {rest > 0 ? <span className="growth-muted">{shown.length ? count(rest, "more thing", "more things") : count(rest, "thing", "things")}</span> : null}
                          </span>
                        ) : (
                          <span className="growth-muted">{W.noThings}</span>
                        );
                      })()}
                      {p.ownerId && owners.has(p.ownerId) ? null : <span className="growth-muted">{`${W.columns.owner}: ${W.nobody}`}</span>}
                    </span>
                  ),
                }))}
              />
            )}
          </section>
        )}
        {total > PLANS_PAGE ? (
          <Pagination
            from={plans.length ? at + 1 : 0}
            to={at + plans.length}
            total={total}
            prevHref={at > 0 ? hrefWith("/plans", { show, at: Math.max(0, at - PLANS_PAGE) || undefined }) : null}
            nextHref={at + plans.length < total ? hrefWith("/plans", { show, at: at + PLANS_PAGE }) : null}
          />
        ) : null}
      </PageBody>
    </>
  );
}
