import type { ReactNode } from "react";
import { CopyButton } from "@brand/react/copy";
import { Card, Chip, buttonClass } from "@brand/react/controls";
import { MachineLine } from "@brand/react/MachineLine";
import { splitPhones, type AgentNote, type PresitNote, type SignalRead } from "@/lib/agent-notes";

/**
 * The SDR agent's two note shapes drawn as cards on the timeline
 * (`lib/agent-notes.ts` reads them). Labels come in translated; the note's own
 * words are the agent's and are shown as written.
 */

export interface AgentNoteLabels {
  signalRead: string;
  /** "Tier {tier}", already formatted by the caller. */
  tier: (tier: number) => string;
  presit: string;
  openPage: string;
  copyLink: string;
  presitRoom: string;
  openRoom: string;
}

const LINK = "text-accent-700 underline-offset-2 hover:text-accent-800 hover:underline";

export function AgentNoteCard({ note, labels }: { note: AgentNote; labels: AgentNoteLabels }) {
  return note.kind === "signal-read" ? (
    <SignalReadCard note={note} labels={labels} />
  ) : (
    <PresitCard note={note} labels={labels} />
  );
}

function SignalReadCard({ note, labels }: { note: SignalRead; labels: AgentNoteLabels }) {
  return (
    <Card className="mt-1.5 space-y-2.5 p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {/* An agent wrote this note: the suite's one voice for machine-written text (den canon v9, 7.6). */}
        <MachineLine compact by={labels.signalRead} className="mr-1" />
        {note.tier !== null ? <Chip tone={note.tier === 1 ? "success" : "quiet"}>{labels.tier(note.tier)}</Chip> : null}
        {note.door ? <Chip tone="accent">{note.door}</Chip> : null}
      </div>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1">
        {note.fields.map((f, i) => (
          <div key={`${f.label}-${i}`} className="contents">
            <dt className="fx-label-sm pt-px">{f.label}</dt>
            <dd className="text-sm break-words text-foreground">{fieldValue(f.label, f.value, note)}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function fieldValue(label: string, value: string, note: SignalRead): ReactNode {
  const key = label.toLowerCase();
  if (key === "source" && note.source?.url) {
    const text = [note.source.board, note.source.date].filter(Boolean).join(", ") || new URL(note.source.url).host;
    return (
      <a href={note.source.url} target="_blank" rel="noopener noreferrer" className={LINK}>
        {text} ↗
      </a>
    );
  }
  if (key === "pain" && note.quote) {
    for (const marked of [`"${note.quote}"`, `“${note.quote}”`]) {
      const at = value.indexOf(marked);
      if (at < 0) continue;
      return (
        <>
          {value.slice(0, at)}
          <q className="italic">{note.quote}</q>
          {value.slice(at + marked.length)}
        </>
      );
    }
  }
  if (key === "who") {
    return splitPhones(value).map((part, i) =>
      "tel" in part ? (
        <a key={i} href={`tel:${part.tel}`} className={`${LINK} whitespace-nowrap`}>
          {part.text}
        </a>
      ) : (
        part.text
      ),
    );
  }
  return value;
}

/**
 * A page is opened or its link copied to send. A room's address is its page in
 * Library, which only the team can open, so it has no Copy link: the link a
 * client gets is made in the room when somebody publishes it.
 */
function PresitCard({ note, labels }: { note: PresitNote; labels: AgentNoteLabels }) {
  const room = note.shape === "room";
  return (
    <Card className="mt-1.5 space-y-2 p-3">
      <MachineLine compact by={room ? labels.presitRoom : labels.presit} />
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={note.url}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClass({ variant: "primary", size: "sm" })}
        >
          {room ? labels.openRoom : labels.openPage}
        </a>
        {room ? null : <CopyButton value={note.url} label={labels.copyLink} />}
        <span className="min-w-0 truncate text-xs text-muted-foreground/70">{note.url.replace(/^https?:\/\//, "")}</span>
      </div>
      {note.text ? <p className="text-sm break-words text-muted-foreground">{note.text}</p> : null}
    </Card>
  );
}
