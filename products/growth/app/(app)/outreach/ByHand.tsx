import NextLink from "next/link";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Avatar } from "@/packages/brand/react/Avatar";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import { TaskOutcomes } from "@/components/outbound/TaskOutcomes";
import "@/components/outbound/outbound.css";
import { CopyButton } from "@/packages/brand/react/copy";
import { Link } from "@/packages/brand/react/Link";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import type { listCallsWaiting, TodayCard } from "@/lib/outbound/tasks";
import { CHANNEL_ROW_WORDS, TASK_WORDS } from "@/lib/outbound/words";
import { completeTaskAction, recordOutcomeAction, skipStepAction } from "./actions";

type CallWaiting = Awaited<ReturnType<typeof listCallsWaiting>>[number];

/** Growth never opens LinkedIn: their profile is the address Fennec holds, opened by the person's own click. */
export function ByHand({ viewerId, cards, calls, manage, everyone }: { viewerId: string; cards: TodayCard[]; calls: CallWaiting[]; manage: boolean; everyone: boolean }) {
  const showOwner = everyone && cards.some((c) => c.owner.id !== viewerId);
  const callSequences = new Set(calls.map((c) => c.sequence.id));
  const oneCallSequence = callSequences.size === 1 ? calls[0]!.sequence : null;
  return (
    <section id="by-hand" className="growth-stack" aria-label="To do by hand">
      <SectionHead
        title="To do by hand"
        aside={byHandLine(cards, calls.length)}
        actions={
          manage ? (
            <SegmentedLinks
              label="Whose list"
              size="sm"
              value={everyone ? "all" : "mine"}
              href={(v) => (v === "all" ? "/outreach?who=all" : "/outreach")}
              options={[
                { value: "mine", label: "Mine" },
                { value: "all", label: "Everyone's" },
              ]}
            />
          ) : undefined
        }
      />
      <div className="growth-stack growth-outreach-today">
        <div className="growth-stack-loose">
              {bySequence(cards).map((group) => {
                const groupNotes = group.cards.filter((c) => c.kind === "linkedin");
                const noneHere = groupNotes.length > 0 && groupNotes.every((c) => !c.person.linkedinUrl);
                return (
                  <section key={group.sequence.id} className="growth-today-group" aria-label={group.sequence.name}>
                    <SectionHead
                      title={group.sequence.name}
                      count={group.cards.length}
                      aside={noneHere ? TASK_WORDS.noProfile : undefined}
                      actions={
                        <Link asChild standalone className="growth-today-group-link">
                          <NextLink href={`/outreach/${group.sequence.id}`}>Open the sequence</NextLink>
                        </Link>
                      }
                    />
                    {group.cards.map((card) => (
                      <TaskCard key={card.stepRowId} card={card} showOwner={showOwner} profileLine={!noneHere} />
                    ))}
                  </section>
                );
              })}
        </div>
        {calls.length ? (
          <section className="growth-seq-col growth-today-calls" aria-label={CHANNEL_ROW_WORDS.todayTitle}>
            <SectionHead title={<span className="growth-today-calls-title"><SuiteHead app="cape" size={20} alt="" />{CHANNEL_ROW_WORDS.todayTitle}</span>} count={calls.length} aside={oneCallSequence ? `From ${oneCallSequence.name}` : undefined} />
            <List label={CHANNEL_ROW_WORDS.todayTitle}>
              {calls.map((c) => (
                <ListItem
                  key={c.stepRowId}
                  lead={<Avatar name={c.person.name} size="md" />}
                  wrap
                  title={c.person.name}
                  sub={
                    <>
                      {/* Each on its own line: a sequence's name may hold a comma of its own. */}
                      {c.person.company ? <span className="growth-today-call-line">{c.person.company}</span> : null}
                      {oneCallSequence ? null : <span className="growth-today-call-line">{`From ${c.sequence.name}`}</span>}
                      <span className="growth-today-call-since">
                        {CHANNEL_ROW_WORDS.onListSince} <LocalTime at={c.since} format="date" className="growth-date-nowrap" />
                        {c.why ? `. ${c.why}` : null}
                      </span>
                    </>
                  }
                  asChild
                >
                  <NextLink href={c.person.contactId ? `/contacts/${c.person.contactId}` : `/outreach/${c.sequence.id}`} />
                </ListItem>
              ))}
            </List>
          </section>
        ) : null}
      </div>
    </section>
  );
}

const DAY = 86_400_000;

function byHandLine(cards: TodayCard[], calls: number): string {
  const callWords = calls ? (calls === 1 ? "1 call waits in Phone" : `${calls} calls wait in Phone`) : null;
  if (!cards.length) return callWords ? `${callWords}.` : "Nothing of yours today.";
  const notes = cards.filter((c) => c.kind === "linkedin").length;
  const tasks = cards.length - notes;
  const late = cards.filter((c) => c.overdue).length;
  const parts = [notes ? (notes === 1 ? "1 LinkedIn note" : `${notes} LinkedIn notes`) : null, tasks ? (tasks === 1 ? "1 task" : `${tasks} tasks`) : null].filter(Boolean).join(" and ");
  return `${parts}${late ? `, ${late} of them late` : ""}${callWords ? `; ${callWords}` : ""}.`;
}

function lateWords(card: TodayCard): string {
  const days = Math.max(1, Math.ceil((Date.now() - card.dueBy.getTime()) / DAY));
  return days === 1 ? "1 day late" : `${days} days late`;
}

function bySequence(cards: TodayCard[]): Array<{ sequence: TodayCard["sequence"]; cards: TodayCard[] }> {
  const groups = new Map<string, { sequence: TodayCard["sequence"]; cards: TodayCard[] }>();
  for (const card of cards) {
    const group = groups.get(card.sequence.id) ?? { sequence: card.sequence, cards: [] };
    group.cards.push(card);
    groups.set(card.sequence.id, group);
  }
  return [...groups.values()];
}

function TaskCard({ card, showOwner, profileLine }: { card: TodayCard; showOwner: boolean; profileLine: boolean }) {
  const ids = (
    <>
      <input type="hidden" name="step_id" value={card.stepRowId} />
      <input type="hidden" name="enrolment_id" value={card.enrolmentId} />
      <input type="hidden" name="sequence_id" value={card.sequence.id} />
    </>
  );
  const linkedin = card.kind === "linkedin";
  const kind = linkedin ? (card.action === "message" ? "LinkedIn message" : "Connection note") : "Task";
  const who = [card.person.title, card.person.company].filter(Boolean).join(", ");
  return (
    <article className="growth-today-card fx-card" aria-label={`${kind} for ${card.person.name}`}>
      <header className="growth-today-head">
        <Avatar name={card.person.name} size="md" />
        <div className="growth-today-who">
          <h3 className="growth-today-name">{card.person.contactId ? <NextLink href={`/contacts/${card.person.contactId}`}>{card.person.name}</NextLink> : card.person.name}</h3>
          {who || (showOwner && card.owner.name) ? (
            <p className="growth-muted">
              {who}
              {showOwner && card.owner.name ? `${who ? ", " : ""}for ${card.owner.name}` : ""}
            </p>
          ) : null}
        </div>
        <span className="growth-today-kind">
          {linkedin ? <ServiceMark service="linkedin" size={16} /> : <Icon name="square-check" />}
          {kind}
          {card.overdue ? <Chip tone="warning" size="sm">{lateWords(card)}</Chip> : null}
        </span>
      </header>
      {card.reason ? <p className="growth-today-why">Why now: {card.reason}</p> : null}
      <p className="growth-today-note">{card.text}</p>
      {profileLine && linkedin && !card.person.linkedinUrl ? <p className="growth-today-why">{TASK_WORDS.noProfile}</p> : null}
      <div className="growth-today-actions">
        <ActionForm action={completeTaskAction}>
          {ids}
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Marking">
            {linkedin ? "I sent it" : "Done"}
          </SubmitButton>
        </ActionForm>
        {linkedin ? <CopyButton value={card.text} label="Copy the note" className={buttonClass({ variant: "secondary" })} /> : null}
        {linkedin && card.person.linkedinUrl ? (
          <Link href={card.person.linkedinUrl} external>
            Open their profile
          </Link>
        ) : null}
        <span className="growth-today-spacer" />
        {linkedin ? <TaskOutcomes name={card.person.name} fields={{ step_id: card.stepRowId, enrolment_id: card.enrolmentId, sequence_id: card.sequence.id }} connect={card.action === "connect"} record={recordOutcomeAction} /> : null}
        <ActionForm action={skipStepAction}>
          {ids}
          <SubmitButton className={buttonClass({ variant: "ghost" })} pendingLabel="Skipping">
            Skip
          </SubmitButton>
        </ActionForm>
      </div>
    </article>
  );
}
