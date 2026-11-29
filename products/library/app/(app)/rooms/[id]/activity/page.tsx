import type { Metadata } from "next";
import { formatDuration } from "@codefox/shared/format";
import Link from "next/link";
import { EVENT_WORDS } from "@/components/rooms/activity/event-words";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { roomActivity } from "@/lib/rooms/visits/activity";
import { REACHED_SECONDS } from "@/lib/rooms/visits/track";
import { repliesOf } from "@/lib/rooms/visits/questions";
import { QuestionReply } from "@/components/rooms/QuestionReply";
import { FollowupAsk, FollowupNote } from "@/components/brain/FollowupNote";
import { listFollowups } from "@/lib/brain/followup/outcome";
import { OFF_WORDS, whyOff } from "@/lib/brain/settings";
import { AI_NOT_READY, aiReady } from "@/lib/ai/status";
import { LocalTime } from "@/components/LocalTime";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { HeatKey, HeatTable, howLong } from "@/components/rooms/activity/HeatTable";
import styles from "@/components/rooms/activity.module.css";
import { Person } from "@/packages/brand/react/Avatar";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { Accordion } from "@/packages/brand/react/Navigation";
import { loadRoom } from "../room";

export const metadata: Metadata = { title: "Room activity" };
export const dynamic = "force-dynamic";

/**
 * A room's visits (design §11.5): who is reading now, a heat view of who read which item
 * and of each item's pages or sections, the questions, and a timeline. Every number is the ported
 * `aggregate()` over the visit rows. Seen by whoever may see the room; its retention is the room's own. Replies the
 * brain drafted (B5) wait here for a person: an answer in its question's box, a follow-up under Follow-ups.
 */
export default async function RoomActivityPage({ params }: { params: Promise<{ id: string }> }) {
  const { room, manage, viewer } = await loadRoom((await params).id);
  const a = await roomActivity(getDb(), room);
  const drafts = await listFollowups(getDb(), viewer, { roomId: room.id, limit: 100 });
  const answerDrafts = new Map(drafts.filter((d) => d.question).map((d) => [d.question!.id, d]));
  const notes = drafts.filter((d) => !d.question);
  const brainOff = await whyOff(getDb(), room.organisationId, "followup", room.spaceId);
  // Drafting needs Admin's gateway to serve a `best` call now, not only to be connected.
  const offWords = brainOff ? OFF_WORDS[brainOff] : (await aiReady("best")) ? null : AI_NOT_READY;
  const replies = await repliesOf(getDb(), a.questions.filter((q) => q.answeredAt).map((q) => q.id));
  const readers = a.people.filter((p) => p.seconds > 0 || p.visits > 0);
  const people = a.people.filter((p) => !p.revoked);
  // Out of the people who still have the room: a revoked invitee's visits stay in the list below, not in the count.
  const opened = people.filter((p) => p.seconds > 0 || p.visits > 0).length;
  const seconds = people.reduce((n, p) => n + p.seconds, 0);
  const waitingQuestions = a.questions.filter((q) => !q.answeredAt).length;
  const describe = (name: string, item: string, seconds: number, extra = "") => (seconds ? `${name} · ${item}: ${formatDuration(seconds)}${extra}` : `${name} · ${item}: not read`);

  return (
    <div className={`${styles.activity} ${styles.report}`}>
      <AutoRefresh everyMs={15_000} />
      <div className={styles.reportHead}>
        <Link className="fx-btn fx-btn-ghost fx-btn-sm" href={`/rooms/${room.id}?panel=activity`}>
          <Icon name="chevron-left" size={16} />
          Back to the room
        </Link>
        <h2 className={styles.reportTitle}>Everything that happened in this room</h2>
        {/* The room in one line, as its Activity panel says it: a room draws no figure tiles. */}
        <p className={styles.summary}>
          {people.length === 0
            ? "Nobody has been invited yet."
            : `${opened} of ${people.length === 1 ? "1 person" : `${people.length} people`} ${opened === 1 ? "has" : "have"} opened it${seconds > 0 ? `, ${formatDuration(seconds, { minutes: seconds >= 120 })} of reading in all` : ""}${a.questions.length ? `, ${a.questions.length === 1 ? "1 question" : `${a.questions.length} questions`}${waitingQuestions ? ` (${waitingQuestions} waiting for an answer)` : ""}` : ""}.`}
        </p>
        <p className={styles.hint}>What each person read and for how long, what they asked, and every event in order. It keeps itself up to date.</p>
      </div>
      <section aria-labelledby="act-now">
        <Card>
        <CardHeader as="h3" title={<span id="act-now">Reading now</span>} ruled />
        <CardBody className={styles.section}>
        
        {a.readingNow.length ? (
          <ul className={styles.live}>
            {a.readingNow.map((r) => (
              <li key={r.visitId} className={styles.liveRow}>
                <Person name={r.name} detail={`${formatDuration(r.seconds)} this visit`} />
                <span className={styles.liveWhere}>
                  <span className={styles.pulse} aria-hidden="true" />
                  On {r.item}
                  {r.part ? `, ${/^\d+$/.test(r.part) ? `page ${r.part}` : r.part}` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.hint}>Nobody right now.</p>
        )}
        </CardBody>
        </Card>
      </section>

      <section aria-labelledby="act-heat">
        <Card>
        <CardHeader as="h3" title={<span id="act-heat">Who read what</span>} subtitle="How long each person spent on each item. A darker square is a longer read." ruled />
        <CardBody className={styles.section}>
        
        {readers.length && a.columns.length ? (
          <>
            <HeatTable
              caption="Reading time per person and item"
              corner="Person"
              rows={readers.map((p) => ({ key: p.id, label: p.name, person: true, detail: `${p.visits} visit${p.visits === 1 ? "" : "s"} · ${howLong(p.seconds)}` }))}
              columns={a.columns}
              value={(row, col) => a.totals.get(row)?.get(col)?.seconds ?? 0}
              describe={(row, col, s) => {
                const c = a.totals.get(row.key)?.get(col.key);
                return describe(row.label, col.title, s, c ? `, ${Math.round(c.depth * 100)}% down the page${Object.keys(c.parts).length ? `, ${c.reached} part${c.reached === 1 ? "" : "s"} read for ${REACHED_SECONDS} s or more` : ""}` : "");
              }}
              max={a.max}
            />
            <HeatKey max={a.max} />
          </>
        ) : (
          <EmptyState moment="waiting" title="No visits to show yet" hint="When someone you invited opens the room and reads, what they read and for how long shows here. Fetching a link records nothing: a visit starts with the reader's first scroll or tap." />
        )}
        </CardBody>
        </Card>
      </section>

      {a.pages.length > 0 && (
        <section aria-labelledby="act-pages">
        <Card>
        <CardHeader as="h3" title={<span id="act-pages">Page by page</span>} subtitle="Where each person spent their time in each item." ruled />
        <CardBody className={styles.section}>
          
          {/* The library's accordion, so each item after the first shows it opens, not an empty card (readiness L75). */}
          <Accordion
            type="multiple"
            defaultValue={a.pages[0] ? [a.pages[0].item.key] : []}
            items={a.pages.map((ph) => ({
              value: ph.item.key,
              title: ph.item.title,
              content: (
                <HeatTable
                  caption={`Reading time per part of ${ph.item.title}`}
                  corner={ph.parts.every((p) => /^\d+$/.test(p.id)) ? "Page" : "Section"}
                  rows={ph.parts.map((p) => ({ key: p.id, label: /^\d+$/.test(p.id) ? `Page ${p.id}` : p.title }))}
                  columns={readers.filter((p) => ph.cells.has(p.id)).map((p) => ({ key: p.id, title: p.name }))}
                  value={(part, person) => ph.cells.get(person)?.[part] ?? 0}
                  describe={(row, col, s) => describe(col.title, `${ph.item.title} › ${row.label}`, s)}
                  max={ph.max}
                />
              ),
            }))}
          />
          <HeatKey max={Math.max(...a.pages.map((p) => p.max))} />
          </CardBody>
        </Card>
      </section>
      )}

      <section aria-labelledby="act-questions">
        <Card>
        <CardHeader as="h3" title={<span id="act-questions">Questions</span>} ruled />
        <CardBody className={styles.section}>
        
        {a.questions.length ? (
          <ul className={styles.questions}>
            {a.questions.map((q) =>
              q.answeredAt ? (
                <li key={q.id} id={`q-${q.id}`} className={styles.question}>
                  <Person name={q.name} detail={q.email} />
                  <p className={styles.questionBody}>{q.body}</p>
                  <span className={styles.meta}>
                    <span>
                      On {q.item}
                      {q.part ? ` › ${/^\d+$/.test(q.part) ? `page ${q.part}` : q.part}` : ""}, <LocalTime at={q.at} />
                    </span>
                    <span>Answered</span>
                  </span>
                  {(replies.get(q.id) ?? []).map((r) => (
                    <p key={r.id} className={styles.answer}>
                      <strong>{r.by}:</strong> {r.body}
                    </p>
                  ))}
                </li>
              ) : (
                <QuestionReply
                  key={q.id}
                  roomId={room.id}
                  manage={manage}
                  question={{ id: q.id, body: q.body, on: q.item, part: q.part, from: { name: q.name, email: q.email } }}
                  draft={answerDrafts.has(q.id) ? { id: answerDrafts.get(q.id)!.id, text: answerDrafts.get(q.id)!.draft, points: answerDrafts.get(q.id)!.points } : undefined}
                  canDraft={!offWords}
                  mail={mailConfig() !== null}
                />
              ),
            )}
          </ul>
        ) : (
          <p className={styles.hint}>No questions yet.</p>
        )}
        </CardBody>
        </Card>
      </section>

      <section aria-labelledby="act-followups">
        <Card>
        <CardHeader as="h3" title={<span id="act-followups">Follow-ups</span>} ruled />
        <CardBody className={styles.section}>
        
        <p className={styles.hint}>
          {offWords ??
            "When someone finishes reading the room, or asks a question, a reply is drafted from the room's own items. Vulpes never sends one: you check it, change it and send it yourself."}
        </p>
        {notes.length > 0 && (
          <ul className={styles.questions} aria-label="Follow-ups to send">
            {notes.map((d) => (
              <FollowupNote
                key={d.id}
                roomId={room.id}
                manage={manage}
                subject={room.name}
                draft={{ id: d.id, text: d.draft, points: d.points, to: { name: d.to.name, email: a.people.find((p) => p.id === d.to.inviteeId)?.email ?? "" }, why: d.trigger === "finished" ? "read every item" : "asked for by a person" }}
              />
            ))}
          </ul>
        )}
        {!offWords && <FollowupAsk roomId={room.id} readers={readers.filter((p) => !p.revoked).map((p) => ({ id: p.id, name: p.name }))} />}
        </CardBody>
        </Card>
      </section>

      <section aria-labelledby="act-timeline">
        <Card>
        <CardHeader as="h3" title={<span id="act-timeline">Timeline</span>} ruled />
        <CardBody className={styles.section}>
        
        {a.timeline.length ? (
          <ol className={styles.timeline}>
            {a.timeline.map((e) => (
              <li key={e.id} className={styles.event}>
                <span className={styles.eventText}>
                  <strong>{e.name}</strong> {EVENT_WORDS[e.kind](e)}
                </span>
                <span className={styles.meta}>
                  <LocalTime at={e.at} />
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className={styles.hint}>Nothing has happened in this room yet.</p>
        )}
        </CardBody>
        </Card>
      </section>
      <p className={styles.hint}>
        {room.retentionDays ? `Visit records are kept for ${room.retentionDays} day${room.retentionDays === 1 ? "" : "s"} after each visit` : "Visit records are kept for the life of the room"}, and never hold an IP address.
      </p>
    </div>
  );
}
