/**
 * A client space's live briefing (B4): the facts as the viewer may see them, read when the screen is
 * opened. What was sent, what they read and what they asked come from the rooms the viewer may see the activity of
 * (`roomFor`: the space's editors and each room's owner) and the sent record (its editors'), exactly as each room's
 * Activity tab and a page's history show them; anyone else reading the space sees the calls and what changed, which
 * are also on the briefing page. Text from outside (a question, a call's lines) is drawn as text, never as markup.
 */
import Link from "next/link";
import { formatDate, formatDateTime, formatDuration } from "@codefox/shared/format";
import type { Briefing, Cite } from "@/lib/brain/brief/assemble";
import { citeHref } from "@/lib/brain/brief/render";
import { Prose } from "@/packages/brand/react/Reading";

function Cited({ cite, fallback }: { cite: Cite | null; fallback: string }) {
  if (!cite) return <>{fallback}</>;
  const text = `${cite.title}, v${cite.version}`;
  return cite.linked ? <Link href={citeHref(cite)}>{text}</Link> : <>{text}</>;
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

function Section({ id, title, empty, children }: { id: string; title: string; empty: string; children: React.ReactNode[] }) {
  return (
    // Straight into the prose, heading then list, so the suite's own spacing between a document's parts holds.
    <>
      <h2 id={id}>{title}</h2>
      {children.length ? <ul aria-labelledby={id}>{children}</ul> : <p className="fx-hint">{empty}</p>}
    </>
  );
}

export function BriefingLive({ facts: b, timeZone, seesRooms }: { facts: Briefing; timeZone: string; seesRooms: boolean }) {
  const when = (d: Date) => formatDate(d, { timeZone });
  return (
    // The briefing reads as a page does: the suite's prose (headings, lists and links in the product's own style).
    <Prose>
      {b.meeting && (
        <Section id="brief-coming" title="Who is coming" empty={`Nobody from ${b.space.name} is on the invite yet.`}>
          {[
            ...b.meeting.coming.map((name) => <li key={`c-${name}`}>{name}</li>),
            ...(b.meeting.others ? [<li key="others">{`${count(b.meeting.others, "other person", "other people")} from ${b.space.name}`}</li>] : []),
          ]}
        </Section>
      )}
      {seesRooms ? (
        <>
          <Section id="brief-sent" title="What we sent" empty="Nothing has been sent from this space yet: no room item and no share outside.">
            {b.sent.map((s, i) => (
              <li key={`s-${i}`}>
                <Cited cite={s.cite} fallback={s.title} />
                {s.via === "room" ? ` in the room ${s.room ?? "a room"}, ${s.how === "added" ? "added" : "published"} on ${when(s.at)} by ${s.by}.` : `, shared ${s.how === "email" ? "by email" : "by a link"} on ${when(s.at)} by ${s.by}.`}
              </li>
            ))}
          </Section>
          <Section id="brief-read" title="What they read" empty="Nobody has been invited to a room in this space yet.">
            {b.read.map((r, i) => (
              <li key={`r-${i}`}>
                {r.visits ? (
                  <>
                    {`${r.person} in ${r.room}: ${count(r.visits, "visit", "visits")}${r.lastAt ? `, last on ${when(r.lastAt)}` : ""}, ${formatDuration(r.seconds, { minutes: true })} in all`}
                    {r.items.map((it, j) => (
                      <span key={`i-${j}`}>
                        {j === 0 ? ": " : ", "}
                        <Cited cite={it.cite} fallback={it.title} />
                        {` ${formatDuration(it.seconds, { minutes: true })}${it.mostOn ? ` (most on ${it.mostOn})` : ""}`}
                      </span>
                    ))}
                    {"."}
                    {r.unopened.length ? ` Not opened: ${r.unopened.join(", ")}.` : ""}
                  </>
                ) : (
                  `${r.person} has not opened ${r.room} yet.`
                )}
              </li>
            ))}
          </Section>
          <Section id="brief-questions" title="Their open questions" empty="No question is waiting for an answer.">
            {b.questions.map((q, i) => (
              <li key={`q-${i}`}>
                {`${q.person} on `}
                <Cited cite={q.cite} fallback={q.on} />
                {`${q.part ? ` (${q.part})` : ""}, ${when(q.at)}: `}
                <q>{q.text}</q>
              </li>
            ))}
          </Section>
        </>
      ) : (
        <p className="fx-hint">What was sent, what they read and what they asked are shown to the people who may edit this space and to each room&apos;s owner, as each room&apos;s Activity is.</p>
      )}
      <Section id="brief-calls" title="The last calls" empty="No call has been filed here yet.">
        {[
          ...b.calls.map((c, i) => (
            <li key={`k-${i}`}>
              <Cited cite={c.cite} fallback={c.cite.title} />
              {c.at ? `, ${when(c.at)}.` : "."}
              {c.decisions.length ? ` Decided: ${c.decisions.join("; ")}.` : ""}
              {c.actions.length ? ` To do: ${c.actions.join("; ")}.` : ""}
            </li>
          )),
          ...(b.heldBack ? [<li key="held">{`${count(b.heldBack, "call page is", "call pages are")} left out: what it holds may not be copied (it looks like it holds a credential, or was purged).`}</li>] : []),
        ]}
      </Section>
      <Section id="brief-changed" title={`What changed here since ${b.calls[0]?.at ? "the last call" : when(b.since)}`} empty="Nothing in this space changed since then.">
        {b.changed.map((c, i) => (
          <li key={`ch-${i}`}>
            <Cited cite={c.cite} fallback={c.cite.title} />
            {`, ${when(c.at)}.`}
          </li>
        ))}
      </Section>
      <p className="fx-hint">{`Read on ${formatDateTime(b.madeAt, { timeZone })} (${timeZone}). Each line names the page and version it comes from.`}</p>
    </Prose>
  );
}
