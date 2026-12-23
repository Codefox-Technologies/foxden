import Link from "next/link";
import { formatDuration } from "@codefox/shared/format";
import { Person } from "@/packages/brand/react/Avatar";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { ActivityLog } from "@/packages/brand/react/ActivityLog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { DayMonth } from "@/components/LocalTime";
import type { FollowupPoint } from "@/lib/db/schema";
import type { GateScreen } from "@/lib/rooms/gate/screens";
import type { RoomActivity } from "@/lib/rooms/visits/activity";
import type { WaitingQuestion } from "@/lib/rooms/visits/questions";
import { eventWhat } from "../activity/event-words";
import { Requests } from "../gate/GatePanel";
import { QuestionReply } from "../QuestionReply";
import e from "./editor.module.css";

export function ActivityPanel({
  roomId,
  manage,
  state,
  activity,
  waiting,
  questions,
  drafts,
  canDraft,
  mail,
}: {
  roomId: string;
  manage: boolean;
  state: "draft" | "published" | "closed";
  activity: RoomActivity | null;
  waiting: GateScreen["waiting"];
  questions: WaitingQuestion[];
  drafts: Map<string, { id: string; text: string; points: FollowupPoint[] }>;
  canDraft: boolean;
  mail: boolean;
}) {
  const people = activity?.people.filter((p) => !p.revoked) ?? [];
  const readers = people.filter((p) => p.visits > 0 || p.seconds > 0).sort((a, b) => (b.lastSeenAt?.getTime() ?? 0) - (a.lastSeenAt?.getTime() ?? 0));
  const unopened = people.filter((p) => !readers.includes(p));
  const seconds = people.reduce((n, p) => n + p.seconds, 0);
  const asks = waiting.length + questions.length;
  const partOf = new Map(activity?.questions.map((q) => [q.id, q.part]) ?? []);
  return (
    <div className={e.panel}>
      {state !== "draft" && <AutoRefresh everyMs={30_000} />}
      {asks > 0 && (
        <section className={e.panelSection} aria-labelledby="side-waiting">
          <h2 id="side-waiting" className={e.panelHead}>
            Waiting on you <span className={e.panelCount}>{asks}</span>
          </h2>
          {waiting.length > 0 && <Requests roomId={roomId} waiting={waiting} manage={manage} />}
          {questions.length > 0 && (
            <ul className={e.questions} aria-label="Questions to answer">
              {questions.map((q) => (
                <QuestionReply key={q.id} roomId={roomId} question={{ ...q, part: partOf.get(q.id) ?? q.part }} manage={manage} draft={drafts.get(q.id)} canDraft={canDraft} mail={mail} />
              ))}
            </ul>
          )}
        </section>
      )}
      {state === "draft" ? (
        asks === 0 && <EmptyState bare moment="waiting" title="Nothing yet" hint="Once the room is published, you see here who opened it and what they read." />
      ) : !readers.length ? (
        <EmptyState bare moment="waiting" title="Nobody has opened it yet" hint="When someone does, you see who, what they read and for how long." />
      ) : (
        <>
          {activity!.readingNow.length > 0 && (
            <section className={e.panelSection} aria-labelledby="side-now">
              <h2 id="side-now" className={e.panelHead}>
                Reading now
              </h2>
              <ul className={e.readers}>
                {activity!.readingNow.map((r) => (
                  <li key={r.visitId}>
                    <Person name={r.name} detail={`On ${r.item}`} size="sm" />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className={e.panelSection} aria-labelledby="side-opened">
            <h2 id="side-opened" className={e.panelHead}>
              Who opened it
            </h2>
            <p className={e.panelNote}>
              {people.length > readers.length ? `${readers.length} of ${people.length} people` : readers.length === 1 ? "1 person" : `${readers.length} people`}
              {seconds > 0 && `, ${formatDuration(seconds, { minutes: seconds >= 120 })} of reading`}
              {activity!.questions.length > 0 && `, ${activity!.questions.length === 1 ? "1 question" : `${activity!.questions.length} questions`}`}
            </p>
            <ul className={e.readers}>
              {readers.map((p) => (
                <li key={p.id}>
                  <Person name={p.name} detail={`${p.visits === 1 ? "1 visit" : `${p.visits} visits`}${p.seconds ? `, read for ${formatDuration(p.seconds, { minutes: p.seconds >= 120 })}` : ""}`} size="sm" />
                  {p.lastSeenAt && (
                    <small className={e.readerWhen}>
                      <DayMonth at={p.lastSeenAt} />
                    </small>
                  )}
                </li>
              ))}
            </ul>
            {unopened.length > 0 && (
              <p className={e.panelNote}>
                Not opened yet: {unopened.slice(0, 6).map((p) => p.name).join(", ")}
                {unopened.length > 6 && ` and ${unopened.length - 6} more`}.
              </p>
            )}
          </section>
          {activity!.timeline.length > 0 && (
            <section className={e.panelSection} aria-labelledby="side-lately">
              <h2 id="side-lately" className={e.panelHead}>
                Lately
              </h2>
              <ActivityLog caption="Lately" entries={activity!.timeline.map((t) => ({ id: t.id, at: t.at, who: { name: t.name, person: t.inviteeId }, what: eventWhat(t) }))} />
            </section>
          )}
          <Link className={`fx-btn fx-btn-sm ${e.panelMore}`} href={`/rooms/${roomId}/activity`}>
            See who read what, page by page
          </Link>
        </>
      )}
    </div>
  );
}
