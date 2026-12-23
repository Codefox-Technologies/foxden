import NextLink from "next/link";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { VisuallyHidden } from "@/packages/brand/react/Spinner";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { MoreAbout } from "@/components/shell/MoreAbout";
import type { DbOrTx } from "@/lib/db/client";
import { eventsSeen } from "@/lib/analytics/events";
import { formNames, goalFigures, goalWhat, listGoals, type GoalRow } from "@/lib/analytics/goals";
import { GOAL_WORDS } from "@/lib/analytics/goal-words";
import type { WebsiteQuestion } from "@/lib/analytics/website";
import { moneyList } from "@/lib/revenue/money";
import type { WebsiteResults } from "@/lib/revenue/results";
import { addGoalAction, archiveGoalAction, updateGoalAction } from "./actions";
import { ArchiveGoal } from "./ArchiveGoal";
import { EMPTY_GOAL, GoalDialog, type GoalStart } from "./GoalDialog";

const n = (v: number) => v.toLocaleString("en-GB");
const CURRENCIES = ["USD", "EUR", "GBP", "ZAR", "AUD", "CAD", "JPY", "CHF", "SEK", "NZD"];

const startOf = (g: GoalRow): GoalStart => ({
  name: g.name,
  kind: g.kind as GoalStart["kind"],
  eventName: g.eventName ?? "",
  propKey: g.propKey ?? "",
  propValue: g.propValue ?? "",
  path: g.pathPattern ?? "",
  formId: g.formId ?? "",
  valueKind: g.valueKind as GoalStart["valueKind"],
  value: g.valueMinor === null ? null : Number(g.valueMinor) / 100,
  currency: g.currency ?? "USD",
  siteId: g.siteId ?? "",
});

export async function ActionsSection({ db, q, base, note, eventsOff }: { db: DbOrTx; q: WebsiteQuestion; base: WebsiteResults; note: string | null; eventsOff: { href: string } | null }) {
  const [goals, forms, events] = await Promise.all([listGoals(db), formNames(db), eventsSeen(db, q)]);
  const figures = await Promise.all(goals.map((g) => goalFigures(db, g, q, new Date(), base)));
  const rest = events.filter((e) => !e.goalId);
  const dialog = { events: events.map((e) => e.name), forms: [...forms.entries()].map(([id, name]) => ({ id, name })), sites: base.sites.map((s) => ({ id: s.id, name: s.name })), currencies: CURRENCIES };
  const rated = figures.some((f) => f.ratePercent !== null);
  const valued = figures.some((f) => f.value.length);
  return (
    <section className="growth-web-section" aria-labelledby="web-actions">
      <SectionHead id="web-actions" title="Actions" aside="What visitors did" actions={<GoalDialog trigger="Add a goal" title="Add a goal" start={EMPTY_GOAL} {...dialog} save={addGoalAction} />} />
      {note ? <p className="growth-results-muted">{note}</p> : null}
      {goals.length || rest.length ? (
        <>
          <Table caption="Goals and actions" density="compact" embedded stack="line">
            <THead>
              <Tr>
                <Th>Action</Th>
                <Th numeric>Times</Th>
                <Th numeric>Per 100 visits</Th>
                {rated ? <Th numeric>Of visitors</Th> : null}
                {valued ? <Th numeric>Value</Th> : null}
                <Th>
                  <VisuallyHidden>Change</VisuallyHidden>
                </Th>
              </Tr>
            </THead>
            <TBody>
              {goals.map((g, i) => {
                const f = figures[i]!;
                return (
                  <Tr key={g.id}>
                    <Td>
                      <span className="growth-goal-name">
                        <b>{g.name}</b>
                        <span className="growth-muted">{goalWhat(g, g.formId ? forms.get(g.formId) : null)}</span>
                      </span>
                    </Td>
                    <Td label="Times" numeric end>
                      {n(f.completions)}
                    </Td>
                    <Td label="Per 100 visits" numeric>{f.per100Visits === null ? null : f.per100Visits.toLocaleString("en-GB")}</Td>
                    {rated ? <Td label="Of visitors" numeric>{f.ratePercent === null ? null : `${f.ratePercent.toLocaleString("en-GB")}%`}</Td> : null}
                    {valued ? <Td label="Value" numeric>{f.value.length ? moneyList(f.value) : null}</Td> : null}
                    <Td end>
                      <GoalDialog inRow trigger="Edit" title={`Edit ${g.name}`} start={startOf(g)} {...dialog} save={updateGoalAction.bind(null, g.id)} />
                      <ArchiveGoal name={g.name} run={archiveGoalAction.bind(null, g.id)} />
                    </Td>
                  </Tr>
                );
              })}
              {rest.map((e) => (
                <Tr key={e.name}>
                  <Td>
                    <span className="growth-goal-name">
                      <span>{e.name}</span>
                      {e.pages.length ? <span className="growth-muted">{e.pages.map((p) => p.path).join(", ")}</span> : null}
                    </span>
                  </Td>
                  <Td label="Times" numeric end>
                    {n(e.events)}
                  </Td>
                  <Td label="Per 100 visits" numeric>{null}</Td>
                  {rated ? <Td label="Of visitors" numeric>{null}</Td> : null}
                  {valued ? <Td label="Value" numeric>{null}</Td> : null}
                  <Td end>
                    <GoalDialog inRow trigger="Make it a goal" title={`Make ${e.name} a goal`} start={{ ...EMPTY_GOAL, name: e.name, eventName: e.name }} {...dialog} save={addGoalAction} />
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          {goals.length ? (
            <MoreAbout title="What a goal counts">
              <ul className="growth-link-notes">
                {GOAL_WORDS.notes.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </MoreAbout>
          ) : null}
        </>
      ) : (
        <p className="growth-results-muted">
          {eventsOff ? GOAL_WORDS.eventsOff : GOAL_WORDS.noEvents}{" "}
          {eventsOff ? (
            <Link asChild>
              <NextLink href={eventsOff.href}>Open the site</NextLink>
            </Link>
          ) : null}
        </p>
      )}
    </section>
  );
}
