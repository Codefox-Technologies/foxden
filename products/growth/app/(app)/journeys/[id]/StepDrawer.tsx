import NextLink from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { KeyFacts, SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { PeopleRows, sameEnteredDay } from "@/components/journeys/PeopleRows";
import { StepOutcomeActions } from "@/components/journeys/StepOutcomeActions";
import { JourneyTimesIn } from "@/components/journeys/zone";
import { StateMark, type GrowthState } from "@/components/moments/StateMark";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { figure } from "@/lib/audience/words";
import { frequencyCap } from "@/lib/campaigns/cap";
import { OUTCOME_COPY, RECIPIENT_OUTCOMES, type Outcomes } from "@/lib/campaigns/results";
import { SKIP_COPY } from "@/lib/campaigns/words";
import { getDb } from "@/lib/db/client";
import { findStep, isActionKind, type JourneyDefinition } from "@/lib/journeys/definition";
import type { namesFor } from "@/lib/journeys/journeys";
import { listJourneyPeople, stepPosts, stepTasks } from "@/lib/journeys/people";
import { journeyResults } from "@/lib/journeys/results";
import { ACTION_SKIP_WORDS, JOURNEY_COPY, KIND_LABELS, laneWords, stepScreenText, stepWords, waitForLanes } from "@/lib/journeys/words";
import { segmentOfJourneyStepAction } from "../actions";

const PAGE = 25;

/** The destination's record page says the same states. */
const POST_MARK: Record<string, GrowthState> = { queued: "waiting", sending: "sending", posted: "published", failed: "failed", dropped: "cancelled" };
const POST_WORDS: Record<string, string> = { queued: "Waiting", sending: "Going", posted: "Delivered", failed: "Failed", dropped: "Not sent" };
const TASK_MARK: Record<string, GrowthState> = { queued: "waiting", sent: "published", failed: "failed", skipped: "cancelled" };
const TASK_WORDS: Record<string, string> = { queued: "Waiting to go", sent: "Made in Customers", failed: "Not made", skipped: "Not sent" };

/** "68%": a share as a whole percentage. */
const whole = (n: number, of: number) => `${of > 0 ? Math.round((n / of) * 100) : 0}%`;

function MailSentence({ label, o, waiting }: { label: string; o: Outcomes; waiting: number }) {
  const parts = [
    `${figure(o.sent)} sent`,
    `at least ${figure(o.opened.n)} opened (${whole(o.opened.n, o.delivered.n || o.sent)})`,
    `${figure(o.clicked.byPerson)} clicked (${whole(o.clicked.byPerson, o.delivered.n || o.sent)})`,
    ...(o.unsubscribed.n ? [`${figure(o.unsubscribed.n)} unsubscribed`] : []),
    ...(o.bounced.n ? [`${figure(o.bounced.n)} bounced`] : []),
    ...(o.spam.n ? [`${figure(o.spam.n)} marked it as spam`] : []),
    ...(waiting ? [`${figure(waiting)} waiting to be sent`] : []),
  ];
  return (
    <span className="growth-jn-figures-line">
      {label}: {parts.join(", ")}.
    </span>
  );
}

export async function StepDrawer({ id, def, names, stepId, query }: { id: string; def: JourneyDefinition; names: Awaited<ReturnType<typeof namesFor>>; stepId: string; query: Record<string, string | string[] | undefined> }) {
  const step = findStep(def, stepId);
  if (!step) return null;
  const db = getDb();
  const asked = textParam(query.lane);
  const lane = step.kind === "split" ? (asked === "b" ? "b" : "a") : asked === "no" ? "no" : "yes";
  const cursor = textParam(query.cursor) ?? null;
  const at = Math.max(0, Number(textParam(query.at) ?? 0) || 0);
  const lanes = step.kind === "branch" || step.kind === "split" || step.kind === "wait_for";
  const action = isActionKind(step.kind);
  const onlyFailed = textParam(query.posts) === "failed";
  const [cap, results, tasks, posts, people] = await Promise.all([
    frequencyCap(db),
    journeyResults(db, id, names, {}, new Date(), { stepId }),
    step.kind === "fennec_task" ? stepTasks(db, id, stepId) : null,
    step.kind === "webhook" ? stepPosts(db, id, stepId, { failed: onlyFailed, after: textParam(query.after) ?? null, limit: PAGE }) : null,
    listJourneyPeople(db, {
      journeyId: id,
      after: cursor,
      limit: PAGE,
      ...(action ? { reached: stepId } : lanes ? { took: { stepId, lane: lane === "a" ? "lane_a" : lane === "b" ? "lane_b" : lane } } : { stepId, state: "in_it", soonest: true }),
    }),
  ]);
  const figures = "error" in results ? null : (results.steps[0] ?? null);
  const base = `/journeys/${id}`;
  const here = (change: Record<string, string | number | undefined>) => hrefWith(base, { step: stepId, ...change });
  const nobody = !figures || (figures.reached === 0 && figures.hereNow === 0);
  const e = step.kind === "email" ? figures?.email : undefined;
  const o = e?.outcomes;
  const words = step.kind === "branch" ? laneWords(step.condition) : step.kind === "wait_for" ? waitForLanes(step) : null;
  const laneChoices =
    step.kind === "split" && figures?.split
      ? figures.split.lanes.map((l) => ({ value: l.key as string, label: `Took ${l.label} (${figure(l.reached)})` }))
      : words && figures?.branch
        ? [
            { value: "yes", label: `Yes: ${words.yes} (${figure(figures.branch.yes)})` },
            { value: "no", label: `No: ${words.no} (${figure(figures.branch.no)})` },
          ]
        : null;
  const sameDay = sameEnteredDay(people.rows, def.time_zone);

  return (
    <UrlDrawer
      title={step.kind === "email" ? step.subject || step.label : stepWords(step, names)}
      subtitle={e && o && !nobody ? <MailSentence label={step.label} o={o} waiting={figures!.hereNow} /> : KIND_LABELS[step.kind]}
      closeHref={base}
    >
      {nobody ? <EmptyState headingLevel={3} title={JOURNEY_COPY.nobodyYet} hint={`${stepScreenText(step, names)}.`} /> : null}

      {e && o && !nobody ? (
        <>
          <div className="growth-actions">
            <StepOutcomeActions outcomes={RECIPIENT_OUTCOMES.map((r) => ({ value: r, label: OUTCOME_COPY[r].label }))} make={segmentOfJourneyStepAction.bind(null, id, stepId)} />
            <NextLink className={buttonClass({ variant: "secondary" })} href={`${base}/emails/${stepId}`}>
              Open the email
            </NextLink>
          </div>
          {e.heldByCap.n ? (
            <p className="growth-muted">
              {figure(e.heldByCap.n)} wait for the frequency cap
              {e.heldByCap.nextAt ? (
                <>
                  ; the next goes <LocalTime at={e.heldByCap.nextAt} format="datetime" tz={def.time_zone} />
                </>
              ) : null}
              . {figure(e.skips.find((k) => k.reason === "capped")?.n ?? 0)} {cap ? `were not sent, at the cap for ${cap.days === 1 ? "a whole day" : `${cap.days} days`}` : "were not sent, held at the cap for its whole window"}.
            </p>
          ) : null}
          {e.links.length ? (
            <section className="growth-stack" aria-label="Its links">
            <SectionHead title="Its links" />
            <Table caption="Links" className="growth-jn-links" layout="fixed" stack="line">
              <THead>
                <Tr>
                  <Th>Link</Th>
                  <Th width={110} numeric>
                    People
                  </Th>
                  <Th width={110} numeric>
                    Clicks
                  </Th>
                </Tr>
              </THead>
              <TBody>
                {e.links.map((l) => (
                  <Tr key={l.position}>
                    <Td>
                      <IdentCell title={`${l.position}. ${l.words || l.destination}`} titleText={l.words || l.destination} sub={l.destination} />
                    </Td>
                    <Td label="People" numeric>
                      {figure(l.people)}
                    </Td>
                    <Td label="Clicks" numeric>
                      {figure(l.clicks)}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
            </section>
          ) : null}
          {e.skips.length ? (
            <section className="growth-stack" aria-label="Not sent">
              <SectionHead title="Not sent" aside="Copies held back by the same rules as an email's." />
              <ul className="growth-journey-reasons">
                {e.skips.map((s) => (
                  <li key={s.reason}>
                    {SKIP_COPY[s.reason]}: <b>{figure(s.n)}</b>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}

      {action && figures?.action && !nobody ? (
        <>
          <KeyFacts
            aria-label="What it came to"
            columns={4}
            items={
              step.kind === "webhook" || step.kind === "fennec_task"
                ? [
                    { key: "reached", label: "Reached it", value: figure(figures.reached), figure: true },
                    { key: "done", label: step.kind === "fennec_task" ? "Made in Customers" : "Delivered", value: figure(figures.action.done), figure: true },
                    { key: "queued", label: "Waiting to go", value: figure(figures.action.queued), figure: true },
                    { key: "failed", label: "Failed or passed over", value: figure(figures.action.failed + figures.action.skippedTotal), figure: true, ...(figures.action.failed + figures.action.skippedTotal ? { tone: "attention" as const } : {}) },
                  ]
                : [
                    { key: "reached", label: "Reached it", value: figure(figures.reached), figure: true },
                    { key: "done", label: "Done", value: figure(figures.action.done), figure: true },
                    { key: "unchanged", label: "Had it already", value: figure(figures.action.unchanged), figure: true },
                    { key: "skipped", label: "Passed over", value: figure(figures.action.skippedTotal), figure: true, ...(figures.action.skippedTotal ? { tone: "attention" as const } : {}) },
                  ]
            }
          />
          {figures.action.skipped.length ? (
            <section className="growth-stack" aria-label="Passed over">
              <SectionHead title="Passed over" aside="Nothing was done for these people at this step." />
              <ul className="growth-journey-reasons">
                {figures.action.skipped.map((k) => (
                  <li key={k.detail}>
                    {ACTION_SKIP_WORDS[k.detail] ?? "Passed over"}: {figure(k.n)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}

      {tasks && !nobody ? (
        <>
          <Table caption="The tasks it asked for in Customers, newest first" layout="fixed" stack="line">
            <THead>
              <Tr>
                <Th>Person</Th>
                <Th>Task</Th>
                <Th width={160}>State</Th>
                <Th width={230}>When</Th>
              </Tr>
            </THead>
            <TBody>
              {tasks.length ? (
                tasks.map((t) => (
                  <Tr key={t.id}>
                    <Td>
                      <IdentCell
                        title={t.email ? <NextLink href={`/contacts/${t.contactId}`}>{t.name ?? t.email}</NextLink> : "Erased"}
                        titleText={t.name ?? t.email ?? "Erased"}
                        sub={t.name ? t.email : undefined}
                      />
                    </Td>
                    <Td label="Task">{t.title}</Td>
                    <Td label="State">
                      <StateMark state={TASK_MARK[t.state]} label={TASK_WORDS[t.state]} />
                    </Td>
                    <Td label="When">
                      <LocalTime at={t.sentAt ?? t.queuedAt} format="datetime" tz={def.time_zone} zone={false} />
                    </Td>
                  </Tr>
                ))
              ) : (
                <Tr>
                  <Td colSpan={4}>It has asked for no task yet.</Td>
                </Tr>
              )}
            </TBody>
          </Table>
          <JourneyTimesIn tz={def.time_zone} />
        </>
      ) : null}

      {posts && !nobody ? (
        <section className="growth-stack" aria-label="What it posted">
          <SegmentedLinks
            label="Which posts"
            size="sm"
            value={onlyFailed ? "failed" : "all"}
            href={(v) => here({ posts: v === "failed" ? "failed" : undefined })}
            options={[
              { value: "all", label: "Every post" },
              { value: "failed", label: "Failed" },
            ]}
          />
          <Table caption="What it posted, newest first" layout="fixed" stack="line">
            <THead>
              <Tr>
                <Th>Person</Th>
                <Th width={140}>State</Th>
                <Th width={80} numeric>
                  Tries
                </Th>
                <Th>Last answer</Th>
                <Th width={230}>When</Th>
              </Tr>
            </THead>
            <TBody>
              {posts.rows.length ? (
                posts.rows.map((p) => (
                  <Tr key={p.id}>
                    <Td>
                      <IdentCell
                        title={p.contactId && p.email ? <NextLink href={`/contacts/${p.contactId}`}>{p.name ?? p.email}</NextLink> : (p.name ?? p.email ?? "Erased")}
                        titleText={p.name ?? p.email ?? "Erased"}
                        sub={p.name ? p.email : undefined}
                      />
                    </Td>
                    <Td label="State">
                      <StateMark state={POST_MARK[p.state]} label={POST_WORDS[p.state]} />
                    </Td>
                    <Td label="Tries" numeric>
                      {figure(p.attempts)}
                    </Td>
                    <Td label="Last answer">{p.reason ?? (p.status ? `HTTP ${p.status}` : "None yet")}</Td>
                    <Td label="When">
                      <LocalTime at={p.at} format="datetime" tz={def.time_zone} zone={false} />
                    </Td>
                  </Tr>
                ))
              ) : (
                <Tr>
                  <Td colSpan={5}>{onlyFailed ? "Nothing it posted has failed." : "It has posted nothing yet."}</Td>
                </Tr>
              )}
            </TBody>
          </Table>
          <JourneyTimesIn tz={def.time_zone} />
          {posts.next ? (
            <span>
              <NextLink className={buttonClass({ variant: "ghost" })} href={here({ posts: onlyFailed ? "failed" : undefined, after: posts.next })}>
                Older posts <Icon name="arrow-right" />
              </NextLink>
            </span>
          ) : null}
        </section>
      ) : null}

      {!nobody && step.kind !== "end" && step.kind !== "webhook" ? (
        <section className="growth-stack" aria-label={action ? "Who reached it" : lanes ? "Who took this path" : "Who is here now"}>
          <SectionHead
            title={action ? "Who reached it" : lanes ? "Who went which way" : step.kind === "email" ? "Waiting for it to go" : "Waiting here"}
            aside={sameDay ? <>All entered on <LocalTime at={sameDay.toISOString()} format="date" tz={def.time_zone} /></> : undefined}
          />
          {laneChoices ? <SegmentedLinks label="Who went which way" size="sm" value={lane} href={(v) => here({ lane: v })} options={laneChoices} /> : null}
          <Table caption={action ? "Who reached it" : lanes ? "Who took this path" : step.kind === "email" ? "Waiting for this email to be handed over" : "Waiting here"} className="growth-jn-people" layout="fixed" stack="line">
            <PeopleRows rows={people.rows} tz={def.time_zone} pick={false} where={action || lanes} entered={!sameDay} empty={{ title: action ? JOURNEY_COPY.nobodyYet : lanes ? "Nobody took this path" : "Nobody is here now", hint: step.kind === "email" ? "Copies go out within a minute or two of someone reaching it." : undefined }} />
          </Table>
          <JourneyTimesIn tz={def.time_zone} />
          {people.next || cursor ? (
            <Pagination
              from={people.rows.length ? at + 1 : 0}
              to={at + people.rows.length}
              prevHref={cursor ? here({ lane: lanes ? lane : undefined }) : null}
              nextHref={people.next ? here({ lane: lanes ? lane : undefined, cursor: people.next, at: at + people.rows.length }) : null}
            />
          ) : null}
        </section>
      ) : null}
    </UrlDrawer>
  );
}
