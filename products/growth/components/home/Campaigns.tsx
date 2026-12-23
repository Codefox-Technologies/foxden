import NextLink from "next/link";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { Meter } from "@/packages/brand/react/Notice";
import { PeoplePlaces } from "@/packages/brand/react/PeoplePlaces";
import { When } from "@/components/review/When";
import type { HomeCampaign } from "@/lib/plans/home";
import type { PlanItem } from "@/lib/plans/items";
import { GOAL_WORDS, KIND_WORDS, planGoalWords, PLANS_COPY } from "@/lib/plans/words";
import { moneyWords } from "@/lib/revenue/money";

/** The library's own limit. */
const PLACES = 40;
const PIECES = 3;

const n = (v: number) => v.toLocaleString("en-GB");

const goalWords = (c: HomeCampaign, money: boolean, thisYear: number) => planGoalWords(c.plan, money, thisYear) ?? PLANS_COPY.list.noGoal;

/** Null with no goal, or a figure this viewer may not see. */
function soFar(c: HomeCampaign): string | null {
  const g = c.goal;
  if (!g || g.current === null) return null;
  if (g.kind === "revenue") {
    const of = (minor: number) => moneyWords({ minor, currency: g.currency ?? "" });
    return `${of(g.current)} of ${of(g.target)}`;
  }
  return `${n(g.current)} of ${n(g.target)} ${g.target === 1 ? GOAL_WORDS[g.kind].one : GOAL_WORDS[g.kind].many}`;
}

/** It counts people Growth can name, few enough for a place each. */
const asPlaces = (c: HomeCampaign) =>
  !!c.goal && c.goal.current !== null && (c.goal.kind === "signups" || c.goal.kind === "visits") && c.goal.target <= PLACES && c.goal.current <= PLACES;

function HowFar({ c, money, thisYear }: { c: HomeCampaign; money: boolean; thisYear: number }) {
  const g = c.goal;
  const places = asPlaces(c);
  const known = !!g && g.current !== null;
  return (
    <div className="growth-campaign-far">
      <p className="growth-campaign-goal">{!places && known ? g.line : goalWords(c, money, thisYear)}</p>
      {places ? (
        <PeoplePlaces people={c.faces} total={g!.current!} goal={g!.target} said={g!.kind === "signups" ? "signed up" : "visited"} />
      ) : known ? (
        <Meter value={Math.max(0, Math.min(g.current!, g.target))} max={g.target} tone="accent" label={soFar(c)!} aria-valuetext={soFar(c)!} inline />
      ) : null}
    </div>
  );
}

function Pieces({ title, pieces, rest, href, none }: { title: string; pieces: PlanItem[]; rest: string | null; href: string; none: string }) {
  return (
    <div className="growth-campaign-pieces">
      <h3>{title}</h3>
      {pieces.length ? (
        <List>
          {pieces.map((p) => (
            <ListItem key={`${p.kind}:${p.id}`} asChild title={p.name || KIND_WORDS[p.kind].label} sub={`${KIND_WORDS[p.kind].label}, ${p.stateWords.toLowerCase()}`} meta={p.at ? <When at={p.at} /> : undefined} wrap>
              <NextLink href={p.href} />
            </ListItem>
          ))}
        </List>
      ) : (
        <p className="growth-muted">{none}</p>
      )}
      {rest ? (
        <NextLink className="growth-section-link" href={href}>
          {rest}
        </NextLink>
      ) : null}
    </div>
  );
}

export function CurrentCampaign({ c, money, thisYear }: { c: HomeCampaign; money: boolean; thisYear: number }) {
  const href = `/plans/${c.plan.id}`;
  const earlier = c.gone.length - PIECES;
  const later = c.next.length - PIECES;
  return (
    <section className="growth-campaign" aria-labelledby="home-campaign">
      <SectionHead
        id="home-campaign"
        title={c.plan.name}
        // The goal's sentence says the days left itself; where the people are drawn instead, they stand here.
        aside={c.goal && c.goal.current !== null && !asPlaces(c) && c.goal.daysLeft !== null && c.goal.current < c.goal.target ? undefined : (c.days ?? undefined)}
        actions={
          <NextLink className="growth-section-link" href={href}>
            Open campaign <Icon name="arrow-right" size={14} />
          </NextLink>
        }
      />
      <HowFar c={c} money={money} thisYear={thisYear} />
      {c.gone.length || c.next.length ? (
        <div className="growth-campaign-run">
          <Pieces title="Gone" pieces={c.gone.slice(-PIECES)} rest={earlier > 0 ? `${n(earlier)} earlier` : null} href={href} none="Nothing has gone yet." />
          <Pieces title="Next" pieces={c.next.slice(0, PIECES)} rest={later > 0 ? `${n(later)} more` : null} href={href} none="Nothing planned next." />
        </div>
      ) : (
        <p className="growth-muted">
          Nothing in it yet. <NextLink href={href}>Add an email, a post or a page</NextLink>
        </p>
      )}
    </section>
  );
}

export function OtherCampaigns({ campaigns, more, money, thisYear }: { campaigns: HomeCampaign[]; more: number; money: boolean; thisYear: number }) {
  if (!campaigns.length) return null;
  return (
    <section className="growth-home-others" aria-labelledby="home-others">
      <SectionHead
        id="home-others"
        title="Other campaigns"
        actions={
          more > 0 ? (
            <NextLink className="growth-section-link" href="/plans">
              {n(more)} more <Icon name="arrow-right" size={14} />
            </NextLink>
          ) : undefined
        }
      />
      <List>
        {campaigns.map((c) => {
          const next = c.next[0];
          return (
            <ListItem
              key={c.plan.id}
              asChild
              wrap
              title={c.plan.name}
              sub={
                <>
                  {planGoalWords(c.plan, money, thisYear) ?? `${PLANS_COPY.list.noGoal}.`} {next ? `Next: ${next.name || KIND_WORDS[next.kind].label}.` : "Nothing planned next."}
                </>
              }
              meta={[soFar(c), c.days].filter(Boolean).join(", ") || undefined}
            >
              <NextLink href={`/plans/${c.plan.id}`} />
            </ListItem>
          );
        })}
      </List>
    </section>
  );
}
