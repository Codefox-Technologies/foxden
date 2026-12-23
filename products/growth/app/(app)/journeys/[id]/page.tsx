import { meetingsBooked } from "@/lib/booking/results";
import { BOOKING_WORDS } from "@/lib/booking/words";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import NextLink from "next/link";
import { notFound, redirect } from "next/navigation";
import { FluidStackBar, type FluidTone } from "@/packages/brand/react/FluidCharts";
import { buttonClass } from "@/packages/brand/react/controls";
import { Facts } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { triggerProduct } from "@/lib/journeys/kinds/suite";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert, Banner } from "@/packages/brand/react/Notice";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { BeforeItStarts } from "@/components/journeys/BeforeItStarts";
import { canvasNodes, HereNow, numbersOf, triggerTitle } from "@/components/journeys/canvas-nodes";
import { JourneyControls } from "@/components/journeys/JourneyControls";
import { JourneyLive } from "@/components/journeys/JourneyLive";
import { HeldNotice } from "@/components/journeys/HeldNotice";
import { ReleaseCard } from "@/components/journeys/ReleaseCard";
import { InspectorFigures, InspectorHead, InspectorSection, InspectorText } from "@/components/inspector/parts";
import { zoneWords } from "@/components/journeys/zone";
import { StateMark, type GrowthState } from "@/components/moments/StateMark";
import { EditorHead } from "@/components/shell/EditorChrome";
import { count, figure } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { OPENED_AT_LEAST } from "@/lib/tracking/words";
import { getDb } from "@/lib/db/client";
import { users, type ExitReason } from "@/lib/db/schema";
import { designContext, personValues } from "@/lib/design/context";
import { renderDocument } from "@/lib/design/render";
import { blockedSentence, checkJourney } from "@/lib/journeys/check";
import { isActionKind, places, type Step } from "@/lib/journeys/definition";
import { hereNow, journeyFeed } from "@/lib/journeys/feed";
import { journeyWithVersions, namesFor, versionsOf } from "@/lib/journeys/journeys";
import { STEP_KINDS } from "@/lib/journeys/kinds";
import { REASON_MAX as JOURNEY_REASON_MAX } from "@/lib/journeys/release";
import { journeyResults } from "@/lib/journeys/results";
import { journeyStanding } from "@/lib/journeys/standing";
import type { Stall } from "@/lib/journeys/stall";
import { ACTION_SKIP_WORDS, entryWords, exitWords, goalWords, JOURNEY_COPY, JOURNEY_REFUSE, KIND_LABELS, laneWords, pathWords, stateChip, stepWords, triggerWords } from "@/lib/journeys/words";
import { listSenders } from "@/lib/mail/senders";
import { HEAD } from "@/lib/brand/head";
import { waitingWords } from "@/lib/outward/words";
import { inArray } from "drizzle-orm";
import { KeepPath } from "@/components/journeys/KeepPath";
import { PeopleDrawer } from "./PeopleDrawer";
import { StepDrawer } from "./StepDrawer";
import {
  archiveJourneyAction,
  duplicateJourneyAction,
  keepPathAction,
  leaveOutHeldAction,
  letInHeldAction,
  pauseJourneyAction,
  releaseJourneyInPlaceAction,
  resumeJourneyAction,
  sendBackJourneyAction,
} from "../actions";

export const metadata: Metadata = { title: "Journey" };

const EXIT_TONE: Record<ExitReason, FluidTone> = {
  finished: "success",
  goal: "success",
  not_mailable: "warning",
  erased: "danger",
  exit_rule: "accent",
  stopped_matching: "neutral",
  removed: "neutral",
  left_out: "neutral",
  journey_archived: "neutral",
  matched_before_start: "neutral",
};
export const dynamic = "force-dynamic";

/** A share as a whole percentage, or none. */
const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : "");

/**
 * One journey, as the design trial's live journey draws it: the slim head with its name, state and figures, what needs
 * a person under it, then the path on the canvas with what each step did and people moving into the steps where
 * someone is now, the live feed, and the inspector for the journey, its start, its end or a step (`JourneyLive`). The
 * decisions a person makes are where they were: a start or a change an assistant asked for (`ReleaseCard`), people
 * waiting past the daily limit (`HeldNotice`), and for a journey that never started, Before it starts and Start, in
 * the journey's own pane. Nothing is changed here: Change this journey opens the editor. Who is in it (`?people=`) and
 * how one step does (`?step=`) open over it.
 */
export default async function JourneyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const query = await searchParams;
  const db = getDb();
  const j = await journeyWithVersions(db, id);
  if (!j) notFound();
  const manage = user.kind !== "agent" && canManage(user);
  const started = j.journey.startedAt !== null;
  // Before it starts there is only the draft, and the editor holds it with what it is checked for and Start.
  if (!started && j.draft?.state === "draft" && j.journey.state !== "archived") redirect(`/journeys/${id}/edit`);
  const shown = j.live ?? j.draft!;
  const def = shown.definition;
  const names = await namesFor(db, def);
  const [standing, check, results, versions, design, senders] = await Promise.all([
    journeyStanding(db, j),
    j.journey.state === "archived" ? Promise.resolve(null) : checkJourney(db, j, user, new Date(), { viewer: user }),
    started ? journeyResults(db, id, names) : Promise.resolve(null),
    versionsOf(db, id),
    designContext(db),
    listSenders(db),
  ]);
  const r = results && !("error" in results) ? results : null;
  // Meetings booked through a booking link in its emails (`lib/booking`): said once there is one.
  const booked = r ? await meetingsBooked(db, { journeyId: id }) : 0;
  // The last 30 days only once it has run twice that: before, it would say much the same figures as since it started.
  const older = started && Date.now() - j.journey.startedAt!.getTime() > 60 * 86_400_000;
  const r30 = older ? await journeyResults(db, id, names, { days: 30 }) : null;
  const month = r30 && !("error" in r30) ? r30 : null;
  const live = j.journey.state === "live";
  const [feed, here] = live ? await Promise.all([journeyFeed(db, id, def), hereNow(db, id)]) : [[], {}];
  const waiting = j.draft?.state === "waiting" ? j.draft : null;
  const chip = stateChip({
    state: j.journey.state,
    pauseReason: j.journey.pauseReason,
    waiting: waiting !== null,
  });
  const people = await peopleNames(db, [...versions.map((v) => v.publishedBy), waiting?.askedBy ?? null]);
  const blocked = check ? blockedSentence(check.blocking) : null;
  const base = `/journeys/${id}`;
  const look = { ...design, values: personValues(user, design.company.name) };
  const senderName = (sid: string | null) => {
    const s = senders.find((x) => x.id === (sid ?? def.sender_id));
    // The name, then the address whole on its own line (never broken at a hyphen), cut with its ellipsis if it must be.
    return s ? (
      <>
        {s.name}
        <span className="growth-jn-address" title={s.email}>
          {s.email}
        </span>
      </>
    ) : (
      "No sender chosen yet"
    );
  };

  const numbers = numbersOf(r?.steps);
  const nodes = canvasNodes(def.steps, names, {
    numbers: started ? numbers : null,
    feet: true,
  });
  const markState: GrowthState = waiting ? "waiting" : j.journey.state === "live" ? "live" : j.journey.state === "paused" ? "paused" : j.journey.state === "archived" ? "archived" : "draft";
  const edit = waiting ? null : j.journey.state === "archived" ? null : j.draft ? "Continue the change" : "Change this journey";

  // ---- the inspector's panes -------------------------------------------------------------------------------------
  // Who left and why: the bar and its legend, each figure leading to the people it counts.
  const leftCard =
    r && r.leftTotal > 0 ? (
      <InspectorSection label="Who left, and why">
        <FluidStackBar
          parts={r.left.map((l) => ({
            key: l.reason,
            label: l.words,
            value: l.n,
            valueLabel: (
              <Link asChild>
                <NextLink href={`${base}?people=left&reason=${l.reason}`} aria-label={`${figure(l.n)} ${l.words}: see who`}>
                  {figure(l.n)}
                </NextLink>
              </Link>
            ),
            tone: EXIT_TONE[l.reason],
          }))}
        />
      </InspectorSection>
    ) : null;

  const startPane =
    !started && check ? (
      <InspectorSection>
        <BeforeItStarts started={false} blocking={check.blocking} advice={check.advice} cohort={check.cohort} changes={[]} positions={null} effects={check.screenEffects} />
      </InspectorSection>
    ) : null;

  // What the journey is for, in its own words: after the next step where there is one (so on a phone it stays with it,
  // above the path), else heading the journey's pane.
  const description = j.journey.description ? (
    <InspectorSection>
      <InspectorText>{j.journey.description}</InspectorText>
    </InspectorSection>
  ) : null;

  // The page's one next step for a journey that has not gone yet: the ask waiting for a person, or Start. On a laptop it
  // heads the journey's pane; on a phone it stands above the path.
  const lead =
    (waiting && check) || startPane ? (
      <>
      {waiting && check ? (
        <InspectorSection>
          <ReleaseCard
            kind={waiting.askKind ?? (started ? "publish" : "start")}
            askedBy={people.get(waiting.askedBy ?? "")?.name ?? null}
            agent={people.get(waiting.askedBy ?? "")?.kind === "agent"}
            askedAt={waiting.askedAt?.toISOString() ?? null}
            note={waiting.askNote}
            summary={summaryOf(check.cohort, check.positions, check.changes.length)}
            fingerprint={check.fingerprint}
            entrants={check.cohort}
            positions={check.positions}
            changes={check.changes.length}
            effects={check.screenEffects}
            languages={check.languages}
            blocked={blocked}
            manage={manage}
            managerWords={JOURNEY_COPY.waitingForManager}
            reasonMax={JOURNEY_REASON_MAX}
            release={releaseJourneyInPlaceAction.bind(null, id)}
            sendBack={sendBackJourneyAction.bind(null, id)}
          />
        </InspectorSection>
      ) : null}
        {startPane}
        {description}
      </>
    ) : null;

  const journeyPane = (
    <>
      {lead ? null : description}
      {r ? (
        <InspectorSection label="So far">
          <InspectorText>
            <b>{figure(r.entered)}</b> entered since <LocalTime at={j.journey.startedAt!.toISOString()} format="date" tz={def.time_zone} />
            <MailWords sent={r.outcomes.sent} clicked={r.outcomes.clicked.byPerson} />.
          </InspectorText>
          {month ? (
            <InspectorText>
              In the last 30 days, <b>{figure(month.entered)}</b> entered
              <MailWords sent={month.outcomes.sent} clicked={month.outcomes.clicked.byPerson} />.
            </InspectorText>
          ) : null}
        </InspectorSection>
      ) : null}
      {r?.goal ? (
        <InspectorSection label="The goal">
          {r.goal.of ? (
            <>
              <FluidStackBar
                height="sm"
                legend={false}
                parts={[
                  { key: "reached", label: "Reached it", value: r.goal.reached, valueLabel: figure(r.goal.reached), tone: "success" },
                  { key: "not", label: "Not yet", value: Math.max(0, r.goal.of - r.goal.reached), valueLabel: figure(Math.max(0, r.goal.of - r.goal.reached)), tone: "neutral" },
                ]}
              />
              <InspectorText>
                <b>{figure(r.goal.reached)}</b> of the {figure(r.goal.of)} who entered more than {count(r.goal.withinDays, "day", "days")} ago reached it ({pct(r.goal.reached, r.goal.of)}).
              </InspectorText>
            </>
          ) : (
            <InspectorText>Nobody has had the {count(r.goal.withinDays, "day", "days")} to reach it yet.</InspectorText>
          )}
        </InspectorSection>
      ) : null}
      {leftCard}
      {started ? (
        <InspectorSection label="Versions">
          {/* Newest first, each on the day it was published in the journey's own zone, by whom. */}
          <Timeline order="descending" timeFormat="date" timeZone={def.time_zone} aria-label="Versions">
            {versions
              .filter((v) => v.publishedAt)
              .map((v) => (
                <TimelineEvent
                  key={v.id}
                  at={v.publishedAt!}
                  title={
                    <span className="growth-chips">
                      <strong>Version {v.number}</strong>
                      <StateMark state={v.state === "live" ? "live" : "archived"} label={v.state === "live" ? "Live" : "Retired"} />
                    </span>
                  }
                  by={v.publishedBy ? (people.get(v.publishedBy)?.name ?? "a person no longer here") : undefined}
                >
                  {v.number > 1 ? versionMoves(v.moved ?? 0, v.stayed ?? 0) : undefined}
                </TimelineEvent>
              ))}
          </Timeline>
        </InspectorSection>
      ) : null}
      {started && j.journey.state !== "archived" && j.draft && !waiting ? (
        <InspectorSection>
          <InspectorText>
            A change is being drafted.{" "}
            <Link asChild>
              <NextLink href={`${base}/edit`}>Continue it</NextLink>
            </Link>
            ; it goes live when a person who can manage {HEAD.place} publishes it.
          </InspectorText>
        </InspectorSection>
      ) : null}
    </>
  );

  const triggerPane = (
    <>
      <InspectorHead icon="zap" tone="ink" kicker="Starts when" title={triggerTitle(triggerWords(def.trigger, names))} />
      <InspectorSection label="Who enters">
        <ul className="growth-ins-list">
          {entryWords(def).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </InspectorSection>
      {r && (standing.held > 0 || booked > 0) ? (
        <InspectorSection label="Since it started">
          {standing.held > 0 ? <InspectorText>{figure(standing.held)} wait to enter.</InspectorText> : null}
          {booked > 0 ? <InspectorText>{BOOKING_WORDS.bookedLine(booked, "this journey's booking links")}</InspectorText> : null}
        </InspectorSection>
      ) : null}
    </>
  );

  const goal = goalWords(def, names);
  const leavesPane = (
    <>
      <InspectorHead icon="flag" kicker="Leaves when" title={goal ?? "No goal"} />
      <InspectorSection label="They leave">
        <ul className="growth-ins-list">
          {exitWords(def, names).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </InspectorSection>
    </>
  );

  const stepPane = (step: Step): ReactNode => {
    const st = r?.steps.find((s) => s.stepId === step.id);
    const page = started ? (
      <NextLink className={buttonClass({ variant: "secondary", size: "sm" })} href={`${base}?step=${step.id}`}>
        How this step does
      </NextLink>
    ) : null;
    const hereLink = st?.hereNow ? (
      <NextLink href={`${base}?people=in_it&at_step=${step.id}`}>
        <HereNow n={st.hereNow} />
      </NextLink>
    ) : null;
    if (step.kind === "email") {
      const o = st?.email?.outcomes;
      return (
        <>
          <InspectorHead icon="mail" tone="accent" kicker={step.label} title={step.subject || "No subject yet"} />
          <InspectorSection>
            <Facts
              items={[
                { label: "Subject", value: step.subject || "None yet" },
                {
                  label: "Preview line",
                  value: step.document.settings.preheader || "None: inboxes show the first words",
                },
                { label: "From", value: senderName(step.sender_id) },
              ]}
            />
          </InspectorSection>
          <InspectorSection label="The email">
            <div className="growth-ins-mail">
              <PreviewFrame
                html={
                  renderDocument(step.document, {
                    ...look,
                    subject: step.subject,
                  }).html
                }
                title={`${step.label}, as a reader gets it`}
                scale={0.5}
                height={360}
              />
            </div>
          </InspectorSection>
          {o && o.sent > 0 ? (
            <InspectorSection label="How it is doing" aside={hereLink}>
              <InspectorFigures
                items={[
                  { key: "sent", value: figure(o.sent), label: "sent" },
                  {
                    key: "opened",
                    value: figure(o.opened.n),
                    label: `${OPENED_AT_LEAST.toLowerCase()}, ${pct(o.opened.n, o.delivered.n || o.sent)}`,
                  },
                  {
                    key: "clicked",
                    value: figure(o.clicked.byPerson),
                    label: `clicked, ${pct(o.clicked.byPerson, o.delivered.n || o.sent)}`,
                  },
                ]}
              />
              {page}
            </InspectorSection>
          ) : started ? (
            <InspectorSection label="How it is doing" aside={hereLink}>
              <InspectorText>Nobody has been sent it yet.</InspectorText>
              {page}
            </InspectorSection>
          ) : null}
        </>
      );
    }
    if (step.kind === "wait") {
      return (
        <>
          <InspectorHead icon={STEP_KINDS.wait.icon} kicker="Wait" title={stepWords(step, names)} />
          {st?.wait ? (
            <InspectorSection label="Right now">
              <InspectorText>
                {st.wait.waiting ? (
                  <>
                    <b>{figure(st.wait.waiting)}</b> {st.wait.waiting === 1 ? "person is" : "people are"} waiting here.
                    {st.wait.nextAt ? (
                      <>
                        {" "}
                        The next moves on{" "}
                        <LocalTime at={st.wait.nextAt.toISOString()} tz={def.time_zone} zone={false} />
                        .
                      </>
                    ) : null}
                  </>
                ) : (
                  "Nobody is waiting here now."
                )}
              </InspectorText>
              <InspectorText>
                <b>{figure(st.reached)}</b> reached it in all.
              </InspectorText>
              {page}
            </InspectorSection>
          ) : null}
        </>
      );
    }
    if (step.kind === "branch") {
      const lanes = laneWords(step.condition);
      return (
        <>
          <InspectorHead icon={STEP_KINDS.branch.icon} kicker="If / else" title={step.label} />
          <InspectorSection label="Asks">
            <InspectorText>{stepWords(step, names)}.</InspectorText>
          </InspectorSection>
          {st?.branch ? (
            <InspectorSection label="So far">
              <div className="growth-ins-split">
                <div>
                  <span className="growth-ins-tag">
                    <Icon name="check" /> {lanes.yes}
                  </span>
                  <b>{figure(st.branch.yes)}</b>
                </div>
                <div>
                  <span className="growth-ins-tag">
                    <Icon name="x" /> {lanes.no}
                  </span>
                  <b>{figure(st.branch.no)}</b>
                </div>
              </div>
              {page}
            </InspectorSection>
          ) : null}
        </>
      );
    }
    if (isActionKind(step.kind)) {
      const a = st?.action;
      return (
        <>
          <InspectorHead icon={STEP_KINDS[step.kind].icon} kicker={KIND_LABELS[step.kind]} title={step.label} />
          <InspectorSection label="Does">
            <InspectorText>{stepWords(step, names)}.</InspectorText>
          </InspectorSection>
          {a && st!.reached > 0 ? (
            <InspectorSection label="So far">
              <InspectorFigures
                items={[
                  { key: "done", value: figure(a.done), label: "done" },
                  { key: "unchanged", value: figure(a.unchanged), label: "had it already" },
                  { key: "skipped", value: figure(a.skippedTotal), label: "passed over" },
                ]}
              />
              {a.skipped.map((k) => (
                <InspectorText key={k.detail}>
                  {ACTION_SKIP_WORDS[k.detail] ?? "Passed over"}: <b>{figure(k.n)}</b>
                </InspectorText>
              ))}
              {page}
            </InspectorSection>
          ) : (
            <InspectorSection>
              <InspectorText>{JOURNEY_COPY.nobodyYet}</InspectorText>
              {page}
            </InspectorSection>
          )}
        </>
      );
    }
    if (step.kind === "split") {
      return (
        <>
          <InspectorHead icon={STEP_KINDS.split.icon} kicker="Split" title={step.label} />
          <InspectorSection label="Sends">
            <InspectorText>{stepWords(step, names)}. Each person always gets the same path in this journey.</InspectorText>
          </InspectorSection>
          {st?.split ? (
            <InspectorSection label="So far">
              <div className="growth-ins-split">
                {st.split.lanes.map((l) => (
                  <div key={l.key}>
                    <span className="growth-ins-tag">
                      <Icon name="percent" /> {pathWords(l)}
                    </span>
                    <b>{figure(l.reached)}</b>
                  </div>
                ))}
              </div>
              <InspectorText>{st.split.comparison.sentence}</InspectorText>
              {/* Keep a path only drafts, so anyone who can use the app may; an archived journey cannot be changed. */}
              <div className="growth-chips">
                {st.split.lanes.map((l, i) => (
                  <KeepPath key={l.key} path={l.key} label={l.label} other={st.split!.lanes[i === 0 ? 1 : 0].label} keep={keepPathAction.bind(null, id, step.id)} disabled={j.journey.state === "archived"} why={j.journey.state === "archived" ? JOURNEY_REFUSE.archived : undefined} />
                ))}
              </div>
              {page}
            </InspectorSection>
          ) : null}
        </>
      );
    }
    return (
      <>
        <InspectorHead icon="flag" kicker="End" title={step.label} />
        <InspectorSection>
          <InspectorText>
            {st ? (
              <>
                <b>{figure(st.reached)}</b> {st.reached === 1 ? "person" : "people"} ended here.
              </>
            ) : (
              "Nobody has ended here yet."
            )}
          </InspectorText>
          {page}
        </InspectorSection>
      </>
    );
  };

  const panes: Record<string, ReactNode> = {
    journey: journeyPane,
    trigger: triggerPane,
    leaves: leavesPane,
  };
  const titles: Record<string, string> = {
    journey: j.journey.name,
    trigger: "What starts it",
    leaves: "When they leave, and the goal",
  };
  for (const p of places(def)) {
    panes[p.step.id] = stepPane(p.step);
    titles[p.step.id] = p.step.kind === "email" ? p.step.label : stepWords(p.step, names);
  }

  return (
    <div className="growth-journey-screen">
      <EditorHead
        name={j.journey.name}
        state={<StateMark state={markState} label={waiting ? waitingWords(manage) : chip.label} />}
        figures={r ? <HeadFigures base={base} r={r} /> : undefined}
        actions={
          <>
            {edit ? (
              <NextLink
                className={buttonClass({
                  variant: "secondary",
                  size: "sm",
                })}
                href={`${base}/edit`}
              >
                <Icon name="pencil" /> {edit}
              </NextLink>
            ) : null}
            <JourneyControls
              id={id}
              name={j.journey.name}
              state={j.journey.state}
              selfPaused={j.journey.state === "paused" && j.journey.pauseReason !== "person"}
              started={started}
              manage={manage}
              pause={pauseJourneyAction}
              resume={resumeJourneyAction}
              archive={archiveJourneyAction}
              duplicate={duplicateJourneyAction}
              size="sm"
            />
          </>
        }
      />
      {r ? (
        <p className="growth-jn-phone-figures">
          <HeadFigures base={base} r={r} />
        </p>
      ) : null}
      <Notices>
        {j.journey.state === "archived" ? (
          <Banner tone="info" title="This journey is archived">
            {started ? "Nobody is in it and nothing more goes. Its results stay here." : "It never started, so nobody was ever in it."} Duplicate makes a new draft of it.
          </Banner>
        ) : null}
        {standing.paused ? (
          <Alert tone={j.journey.pauseReason === "person" ? "warning" : "danger"} title="Paused">
            {standing.paused}
            {manage ? null : ` A person who can manage ${HEAD.place} resumes it.`}
          </Alert>
        ) : null}
        {j.draft?.state === "draft" && j.draft.sentBackAt ? (
          <Alert tone="info" title={`Sent back by ${standing.sentBackByName ?? "a person no longer here"}`}>
            <span className="growth-sent-back">{j.draft.sentBackReason}</span>
          </Alert>
        ) : null}
        {standing.held > 0 ? (
          <HeldNotice id={id} held={standing.held} byTool={standing.heldByTool} limit={def.entry.daily_limit} manage={manage} letIn={letInHeldAction} leaveOut={leaveOutHeldAction} />
        ) : null}
        {standing.stalled ? <StallAlert stall={standing.stall} zone={def.time_zone} /> : null}
        {standing.fennecWait ? (
          <Alert tone="warning" title="Its emails wait for Fennec">
            {standing.fennecWait}
          </Alert>
        ) : null}
        {standing.segmentsChanged.map((s) => (
          <Alert key={s} tone="info">
            {s}
          </Alert>
        ))}
        {standing.couldNotMove > 0 ? (
          <Alert
            tone="danger"
            title={`Could not move ${standing.couldNotMove === 1 ? "1 person" : `${standing.couldNotMove} people`}`}
            action={<NextLink href={`${base}?people=could_not_move`}>See who</NextLink>}
          >
            Something went wrong each time they were moved on. They are tried again every hour; take them out if it goes on.
          </Alert>
        ) : null}
        {started && j.journey.state !== "archived" && check && check.blocking.length && j.live && !waiting ? (
          <Alert tone="warning" title="Something it needs is missing">
            {blockedSentence(check.blocking)}
          </Alert>
        ) : null}
      </Notices>
      <JourneyLive
        journeyId={id}
        label={`${j.journey.name}: its path`}
        nodes={nodes}
        start={{
          // Something in another product starts it (a deal in Fennec, a booking in Arctic, a call in Cape, a release in
          // Corsac): that product's own mark in the tile, in place of the trigger's icon.
          ...(triggerProduct(def.trigger.kind) ? { mark: <SuiteHead app={triggerProduct(def.trigger.kind)!} size={20} /> } : { icon: "zap" as const, markTone: "ink" as const }),
          kicker: "Starts when",
          title: triggerTitle(triggerWords(def.trigger, names)),
        }}
        finish={{
          icon: "flag",
          kicker: "Leaves when",
          title: goal ?? "At the end of the path",
          detail: exitWords(def, names).slice(0, -1).join(" ") || undefined,
        }}
        panes={panes}
        titles={titles}
        live={live}
        feed={feed.map((f) => ({
          id: f.id,
          at: f.at.toISOString(),
          who: f.who,
          what: f.what,
          stepId: f.stepId,
        }))}
        here={here}
        timeZone={def.time_zone}
        // A draft's pane already says who starts it (Start, its ask, or the note for one who cannot): only a started
        // journey's times need their zone said.
        note={started ? <>Times are {zoneWords(def.time_zone)}</> : undefined}
        lead={lead}
      />
      {query.people ? <PeopleDrawer id={id} user={user} def={def} names={names} startedAt={j.journey.startedAt} query={query} /> : typeof query.step === "string" ? <StepDrawer id={id} def={def} names={names} stepId={query.step} query={query} /> : null}
    </div>
  );
}

/**
 * A journey that has not run on time: what is late, each part since its own time, and that it is tried again.
 */
function StallAlert({ stall, zone }: { stall: Stall; zone: string }) {
  // Each part keeps its own time: people can still come in by hand or by a tool while the check is late, so one
  // merged "since" would say something false.
  return (
    <Alert tone="danger" title="Not running on time">
      {stall.scanSince ? (
        <>
          The check for who should enter has not finished since <LocalTime at={stall.scanSince.toISOString()} tz={zone} zone={false} />.{" "}
        </>
      ) : null}
      {stall.due ? (
        <>
          {stall.due.n === 1 ? "1 person due to move on has" : `${figure(stall.due.n)} people due to move on have`} waited since{" "}
          <LocalTime at={stall.due.since.toISOString()} tz={zone} zone={false} />.{" "}
        </>
      ) : null}
      It is tried again by itself.
    </Alert>
  );
}

/** What publishing a version did to the people in it, in words a person can use. */
function versionMoves(moved: number, stayed: number): string {
  const people = (n: number) => (n === 1 ? "1 person" : `${figure(n)} people`);
  if (!moved && !stayed) return "Nobody was in it to move.";
  if (!stayed) return `${people(moved)} moved onto it.`;
  if (!moved) return `${people(stayed)} finished on the version they started.`;
  return `${people(moved)} moved onto it; ${people(stayed)} finished on the version they started.`;
}

/** The head's figures, each leading to the people it counts; a nought is said, not linked to an empty list. */
function HeadFigures({ base, r }: { base: string; r: { inNow: number; finished: number; leftTotal: number } }) {
  const items = [
    { n: r.inNow, words: "in it now", state: "in_it" },
    { n: r.finished, words: "finished", state: "finished" },
    { n: r.leftTotal, words: "left", state: "left" },
  ];
  return (
    <>
      {items.map((i) =>
        i.n > 0 ? (
          <NextLink key={i.state} href={`${base}?people=${i.state}`}>
            <b>{figure(i.n)}</b> {i.words}
          </NextLink>
        ) : (
          <span key={i.state}>
            <b>0</b> {i.words}
          </span>
        ),
      )}
    </>
  );
}

/** ", its emails went out 5 times, and 1 person clicked": what its emails did, after how many entered. */
function MailWords({ sent, clicked }: { sent: number; clicked: number }) {
  if (!sent) return null;
  return (
    <>
      , its emails went out <b>{figure(sent)}</b> {sent === 1 ? "time" : "times"}
      {clicked ? (
        <>
          , and <b>{figure(clicked)}</b> {clicked === 1 ? "person" : "people"} clicked
        </>
      ) : ", and nobody has clicked yet"}
    </>
  );
}

/** What needs a person, in a short stack under the head; nothing when nothing does. */
function Notices({ children }: { children: ReactNode }) {
  const any = (Array.isArray(children) ? children : [children]).flat().some(Boolean);
  return any ? <div className="growth-journey-notices">{children}</div> : null;
}

/** What a start or a publish will do, in one line for its dialog and its card. */
function summaryOf(cohort: number | null, positions: { move: number; stay: number } | null, changes: number): string {
  const parts: string[] = [];
  if (cohort !== null) parts.push(`${cohort === 1 ? "1 person enters" : `${cohort.toLocaleString("en-GB")} people enter`} at once.`);
  if (positions && positions.move + positions.stay > 0) parts.push(`${positions.move} can move to the new path where they stand; ${positions.stay} finish as they started.`);
  if (changes) parts.push(`${changes === 1 ? "1 change" : `${changes} changes`} go live.`);
  if (!parts.length) parts.push("People enter as its trigger says, one at a time.");
  return parts.join(" ");
}

async function peopleNames(db: ReturnType<typeof getDb>, ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  const rows = wanted.length ? await db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, wanted)) : [];
  return new Map(rows.map((u) => [u.id, u]));
}
