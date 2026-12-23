import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { Pagination } from "@/packages/brand/react/Navigation";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { ListFilters } from "@/app/(app)/campaigns/ListFilters";
import { PeopleRows } from "@/components/journeys/PeopleRows";
import { PeopleTable } from "@/components/journeys/PeopleTable";
import { count } from "@/lib/audience/words";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { ExitReason } from "@/lib/db/schema";
import { places, type JourneyDefinition } from "@/lib/journeys/definition";
import type { namesFor } from "@/lib/journeys/journeys";
import { journeyResults } from "@/lib/journeys/results";
import { listJourneyPeople, PEOPLE_STATES, type PeopleState } from "@/lib/journeys/people";
import { ENROLMENT_COPY, EXIT_COPY, JOURNEY_COPY, stepScreenText } from "@/lib/journeys/words";
import { leaveOutHeldAction, letInHeldAction, removeFromJourneyAction } from "../actions";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { JourneyTimesIn } from "@/components/journeys/zone";
import { LIST_PAGE } from "@/lib/list-page";

const TITLES: Record<string, string> = { in_it: "In it now", held: "Waiting to enter", finished: "Who finished", left: "Who left", could_not_move: "Could not be moved on" };

const PAGE = LIST_PAGE;
const STATE_WORDS: Record<PeopleState, string> = { in_it: ENROLMENT_COPY.active, held: ENROLMENT_COPY.held, finished: ENROLMENT_COPY.done, left: ENROLMENT_COPY.left };
const REASONS = (Object.keys(EXIT_COPY) as ExitReason[]).filter((r) => r !== "matched_before_start" && r !== "finished");

/** "Could not move" is the people the engine has failed to move on six times or more. */
export async function PeopleDrawer({ id, user, def, names, startedAt, query }: { id: string; user: User; def: JourneyDefinition; names: Awaited<ReturnType<typeof namesFor>>; startedAt: Date | null; query: Record<string, string | string[] | undefined> }) {
  const db = getDb();
  const rawState = textParam(query.people);
  const stuck = rawState === "could_not_move";
  const state = !stuck && rawState && (PEOPLE_STATES as readonly string[]).includes(rawState) ? (rawState as PeopleState) : null;
  const rawReason = textParam(query.reason);
  const reason = state === "left" && rawReason && (REASONS as string[]).includes(rawReason) ? (rawReason as ExitReason) : null;
  const steps = places(def).map((p) => ({ id: p.step.id, words: stepScreenText(p.step, names) }));
  const rawStep = textParam(query.at_step);
  const stepId = rawStep && steps.some((s) => s.id === rawStep) ? rawStep : null;
  const cursor = textParam(query.cursor) ?? null;
  const at = Math.max(0, Number(textParam(query.at) ?? 0) || 0);
  const [page, results] = await Promise.all([
    listJourneyPeople(db, { journeyId: id, state: stepId ? "in_it" : state, exitReason: reason, stepId, stuck, after: cursor, limit: PAGE }),
    startedAt ? journeyResults(db, id, names) : Promise.resolve(null),
  ]);
  const r = results && !("error" in results) ? results : null;
  const total = !r || stepId || stuck || reason ? null : state === "in_it" ? r.inNow : state === "finished" ? r.finished : state === "left" ? r.leftTotal : state === "held" ? r.held : r.inNow + r.finished + r.leftTotal + r.held;
  const filtered = Boolean(state || stepId || stuck);
  const held = state === "held";
  const values = { people: stuck ? "could_not_move" : (state ?? ""), reason: reason ?? "", at_step: stepId ?? "" };
  const facets = [
    ...(state === "left" ? [{ name: "reason", label: "Why they left", options: REASONS.map((r) => ({ value: r, label: EXIT_COPY[r] })) }] : []),
    { name: "at_step", label: "At step", options: steps.map((s) => ({ value: s.id, label: s.words })) },
  ];
  const base = `/journeys/${id}`;
  const tally: LinkSentencePart[] = [];
  if (r) {
    const parts = [
      { n: r.inNow, state: "in_it", words: "in it now" },
      { n: r.held, state: "held", words: r.held === 1 ? "waits to enter" : "wait to enter" },
      { n: r.finished, state: "finished", words: "finished" },
      { n: r.leftTotal, state: "left", words: "left" },
    ].filter((p) => p.n > 0);
    parts.forEach((p, i) => {
      if (i) tally.push(i === parts.length - 1 ? " and " : ", ");
      tally.push({ href: hrefWith(base, { people: p.state }), count: p.n, words: p.words, current: values.people === p.state });
    });
    if (tally.length) tally.push(".");
  }
  return (
    <UrlDrawer title={TITLES[values.people] ?? "Who is in it"} subtitle={tally.length ? <LinkSentence as="span" className="growth-tallies" parts={tally} /> : undefined} closeHref={base}>
        <PeopleTable
          id={id}
          ids={page.rows.filter((p) => (held ? p.state === "held" : p.state === "active")).map((p) => p.contactId)}
          held={held}
          manage={user.kind !== "agent" && canManage(user)}
          remove={removeFromJourneyAction}
          letIn={letInHeldAction}
          leaveOut={leaveOutHeldAction}
          toolbar={
            <ToolbarBand label="Which people">
              <SegmentedLinks
                label="Who"
                size="sm"
                value={values.people || "all"}
                href={(v) => hrefWith(base, { people: v })}
                options={[{ value: "all", label: "Everyone" }, ...PEOPLE_STATES.map((s) => ({ value: s as string, label: STATE_WORDS[s] })), { value: "could_not_move", label: "Could not move" }]}
              />
              <ListFilters facets={facets} values={values} matching={total !== null ? count(total, "person", "people") : count(page.rows.length + at, "person", "people") + (page.next ? " and more" : "")} />
            </ToolbarBand>
          }
        >
          <PeopleRows
            rows={page.rows}
            tz={def.time_zone}
            // Finished or left: nobody has a move to come, so the column is not drawn.
            next={state !== "finished" && state !== "left"}
            pick={held || state === "in_it" || stepId !== null || stuck}
            empty={filtered ? { title: "Nobody here", hint: "Nobody in this journey matches that filter. Choose Everyone to see them all.", filtered: true } : { title: JOURNEY_COPY.nobodyIn, hint: startedAt ? "People enter as its trigger says." : "Nobody enters until it starts." }}
          />
        </PeopleTable>
        <JourneyTimesIn tz={def.time_zone} />
        {page.next || cursor ? (
          <Pagination
            from={page.rows.length ? at + 1 : 0}
            to={at + page.rows.length}
            total={total ?? undefined}
            // Paged forward by the last row: Back starts again at the first page.
            prevHref={cursor ? hrefWith(base, { people: values.people || "all", reason: values.reason || undefined, at_step: values.at_step || undefined }) : null}
            nextHref={page.next ? hrefWith(base, { people: values.people || "all", reason: values.reason || undefined, at_step: values.at_step || undefined, cursor: page.next, at: at + page.rows.length }) : null}
          />
        ) : null}
    </UrlDrawer>
  );
}
