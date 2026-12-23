import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import { buttonClass } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { PersonDrawer } from "../PersonPanel";
import { SequencePeople } from "./People";
import { StepList } from "@/components/outbound/StepList";
import { sequenceMark } from "@/components/outbound/marks";
import { SequenceAction } from "@/components/outbound/SequenceControls";
import { SequenceReleaseCard } from "@/components/outbound/SequenceReleaseCard";
import { shownMailboxes, VersionShown } from "@/components/outbound/VersionShown";
import { StateMark } from "@/components/moments/StateMark";
import { PageHead } from "@/components/shell/PageHead";
import "@/components/outbound/outbound.css";
import { figure } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { enrolments, users } from "@/lib/db/schema";
import { checkSequence } from "@/lib/outbound/check";
import { stepDays } from "@/lib/outbound/definition";
import { sequenceRows } from "@/lib/outbound/list";
import { listOutreachMailboxes } from "@/lib/outbound/mailboxes";
import { sequenceResults } from "@/lib/outbound/results";
import { replyWords, SendingHealth, SequenceSoFar, SequenceVersions, type LatestReply } from "@/components/outbound/SequenceResults";
import { sequenceWithVersions, workingVersion } from "@/lib/outbound/sequences";
import { sequenceSummary, stepLine } from "@/lib/outbound/summary";
import { ENROL_WORDS } from "@/lib/outbound/words";
import { archiveSequenceAction, duplicateSequenceAction, keepOnlyVersionAction, pauseSequenceAction, releaseWaitingSequenceAction, resumeSequenceAction, sendBackSequenceAction } from "../actions";

export const metadata: Metadata = { title: "Sequence" };
export const dynamic = "force-dynamic";

/**
 * A sequence (DESIGN 12.4): its state and what it brought, a start or a change a tool asked for (released here, against
 * the print drawn), its steps, each with its day, what it brought (So far, Versions to try and Sending health, A10), and its people.
 */
export default async function SequencePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const query = await searchParams;
  const db = getDb();
  const s = await sequenceWithVersions(db, id);
  if (!s) notFound();
  // Before it starts there is only the draft, and the editor holds it with its checks and Start; people already waiting
  // to go in are let in here.
  if (!s.live && s.draft?.state === "draft" && s.sequence.state !== "archived" && !(await db.select({ id: enrolments.id }).from(enrolments).where(eq(enrolments.sequenceId, id)).limit(1)).length) redirect(`/outreach/${id}/edit`);
  const working = workingVersion(s)!;
  const shown = s.live ?? working;
  const def = shown.definition;
  const waiting = s.draft?.state === "waiting" ? s.draft : null;
  const manage = user.kind !== "agent" && canManage(user);
  const [row] = (await sequenceRows(db, { archived: s.sequence.state === "archived" })).filter((r) => r.id === id);
  // One primary on the head (DESIGN 12.4): Add people once it runs, Edit before it does.
  const edit =
    s.sequence.state !== "archived" ? (
      <NextLink className={buttonClass({ variant: waiting || s.live ? "secondary" : "primary" })} href={`/outreach/${id}/edit`}>
        <Icon name="pencil" /> Edit
      </NextLink>
    ) : null;
  const mark = sequenceMark(s.sequence.state, waiting !== null, manage, s.live !== null && s.draft !== null);
  const asker = waiting?.askedBy ? (await db.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, waiting.askedBy)).limit(1))[0] : null;
  const resumeProblem = manage && s.live && s.sequence.state === "paused"
    ? (await checkSequence(db, s.live.definition)).blocking[0]?.sentence : null;
  const check = waiting ? await checkSequence(db, waiting.definition) : null;
  const [waitingPeopleRow] = (await db.execute(sql`SELECT count(*)::int AS n FROM enrolments WHERE sequence_id = ${id} AND state = 'waiting' AND held_by IS DISTINCT FROM 'handover'`)) as unknown as Array<{ n: number }>;
  const waitingPeople = waitingPeopleRow?.n ?? 0;
  const results = await sequenceResults(db, id);
  const used = new Set([...def.mailbox_ids, ...results.mailboxes.map((m) => m.mailboxId)]);
  const mailboxes = (await listOutreachMailboxes(db)).filter((m) => used.has(m.id));
  // What just happened: the latest people to answer it, with their faces.
  const latest: LatestReply[] = ((await db.execute(sql`
    SELECT m.id, m.at, m.kind, m.label, m.contact_id, c.first_name, c.last_name, c.email
    FROM outreach_messages m JOIN enrolments e ON e.id = m.enrolment_id LEFT JOIN contacts c ON c.id = m.contact_id
    WHERE e.sequence_id = ${id} AND m.direction = 'in' AND m.kind IN ('reply', 'stop_request')
    ORDER BY m.at DESC LIMIT 4`)) as unknown as Array<{ id: string; at: string | Date; kind: string | null; label: string | null; contact_id: string | null; first_name: string | null; last_name: string | null; email: string | null }>).map((r) => ({
    id: r.id,
    name: [r.first_name, r.last_name].filter(Boolean).join(" ") || r.email || "Someone",
    contactId: r.contact_id,
    at: new Date(r.at).toISOString(),
    words: replyWords(r.kind, r.label),
  }));

  // What Add people just did, told here by the numbers in the address.
  const figure = (key: string) => Math.max(0, Math.trunc(Number(query[key]) || 0));
  const [inNow, held, leftOut] = [figure("added"), figure("waiting"), figure("left")];
  const addedWords =
    query.added === undefined
      ? null
      : `${inNow === 0 ? "Nobody is in yet" : inNow === 1 ? "1 person is in" : `${inNow} people are in`}${held ? `, ${held} wait${held === 1 ? "s" : ""} for the day's limit` : ""}${leftOut ? `, ${leftOut} left out` : ""}.`;

  return (
    <>
      <PageHead
        composition="record"
        title={s.sequence.name}
        state={<StateMark state={mark.state} label={mark.label} />}
        description={s.sequence.description || sequenceSummary(def)}
        actions={
          // Most used first (the head draws three beside its last and folds the rest into More): Edit leads once it runs.
          <>
            {s.live ? edit : null}
            {s.sequence.state === "live" ? <SequenceAction act="pause" id={id} name={s.sequence.name} run={pauseSequenceAction} /> : null}
            {manage && s.sequence.state === "paused" && !resumeProblem ? <SequenceAction act="resume" id={id} name={s.sequence.name} run={resumeSequenceAction} /> : null}
            <SequenceAction act="duplicate" id={id} name={s.sequence.name} run={duplicateSequenceAction} />
            {manage && s.sequence.state !== "archived" ? <SequenceAction act="archive" id={id} name={s.sequence.name} run={archiveSequenceAction} /> : null}
            {s.live ? null : edit}
            {s.live && s.sequence.state !== "archived" ? (
              <NextLink className={buttonClass({ variant: "primary" })} href={`/outreach/${id}/add`}>
                <Icon name="user-plus" /> Add people
              </NextLink>
            ) : null}
          </>
        }
      />
      <div className="growth-body">
        {addedWords ? <Alert tone={inNow || held ? "success" : "warning"}>{addedWords}</Alert> : null}
        {resumeProblem && <Alert tone="warning" title="Before resuming" action={<NextLink href="/settings/outreach">Check services</NextLink>}>{resumeProblem}</Alert>}
        {waiting ? (
          <SequenceReleaseCard
            kind={s.live ? "publish" : "start"}
            askedBy={asker?.name ?? null}
            agent={asker?.kind === "agent"}
            askedAt={waiting.askedAt?.toISOString() ?? null}
            note={waiting.askNote}
            shown={<VersionShown definition={waiting.definition} mailboxes={await shownMailboxes(db, waiting.definition)} settings={{ dailyNew: s.sequence.dailyNew, ruleEntries: s.sequence.ruleEntries }} />}
            fingerprint={waiting.fingerprint}
            settings={{ dailyNew: s.sequence.dailyNew, ruleEntries: s.sequence.ruleEntries }}
            blocked={check?.blocking[0]?.sentence ?? null}
            manage={manage}
            release={releaseWaitingSequenceAction.bind(null, id)}
            sendBack={sendBackSequenceAction.bind(null, id)}
          />
        ) : null}
        {s.live && s.draft && !waiting ? (
          <Alert tone="info" title="A change is drafted" action={<NextLink href={`/outreach/${id}/edit`}>Open the editor</NextLink>}>
            The live version below runs on until a person who can manage it publishes the change.
          </Alert>
        ) : null}
        {!s.live && !waiting ? (
          <Alert tone="info" title="Not started yet" action={<NextLink href={`/outreach/${id}/edit`}>Open the editor</NextLink>}>
            Nothing goes until a person who can manage it starts it from the editor.
          </Alert>
        ) : null}
        {waitingPeople > 0 ? (
          <Alert tone="info" title={ENROL_WORDS.letIn(waitingPeople)} action={<NextLink href="#people">Let them in</NextLink>}>
            {waitingPeople === 1 ? "1 person waits" : `${waitingPeople} people wait`} to be let in, released against exactly what is drawn below.
          </Alert>
        ) : null}
        <div className="growth-seq-grid">
          <section className="growth-seq-col" aria-label="Steps">
            <SectionHead title="Steps" aside={s.sequence.description ? sequenceSummary(def) : undefined} />
            <StepList label={`${s.sequence.name}: its steps`} def={def} />
          </section>
          <SequenceSoFar started={!!s.live} results={results} inNow={row?.inNow ?? 0} stopped={row?.stopped ?? 0} latest={latest} />
          <SendingHealth results={results} mailboxes={mailboxes} />
        </div>
        <SequenceVersions results={results} stepNames={Object.fromEntries(def.steps.map((step, i) => [step.id, stepLine(step, stepDays(def)[i]!)]))} keepOnly={s.sequence.state === "archived" ? undefined : keepOnlyVersionAction.bind(null, id)} />
        <SequencePeople id={id} user={user} state={query.state} />
      </div>
      {typeof query.person === "string" ? <PersonDrawer contactId={query.person} closeHref={`/outreach/${id}`} /> : null}
    </>
  );
}
