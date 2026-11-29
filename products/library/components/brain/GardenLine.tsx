/**
 * The gardener's line on a space's Checks view (B3): when it last tended the space, what it changed,
 * what waits for a person, and when it tends next, or why it does not tend here. The counts above it are the reader's
 * own lint; this line is only what the gardener did (lib/brain/garden/note.ts). An admin also finds "Tend this space
 * now" here (H9, lib/brain/garden/now.ts), wherever the gardener runs.
 */
import Link from "next/link";
import { formatRelativeTime } from "@codefox/shared/format";
import { sessionHref } from "@/lib/ai-sessions/words";
import { gardenNote } from "@/lib/brain/garden/note";
import { TEND_NOW_FLOOR_MS } from "@/lib/brain/garden/now";
import { OFF_WORDS } from "@/lib/brain/settings";
import { getDb } from "@/lib/db/client";
import type { SpaceView, Viewer } from "@/lib/spaces/access";
import { TendNowButton } from "./TendNow";

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const STOPPED: Record<string, string> = {
  cap: "at the most steps one run takes",
  limited: "at the AI limit for the day",
  unavailable: "because the AI did not answer",
};

export async function GardenLine({ viewer, space }: { viewer: Viewer; space: Pick<SpaceView, "id" | "kind"> }) {
  const note = await gardenNote(getDb(), viewer, space);
  if (note.off && !note.last) return null;
  const last = note.last;
  const did = last ? [last.pages ? `changed ${n(last.pages, "page", "pages")}` : null, last.suggestions ? `suggested ${n(last.suggestions, "change", "changes")}` : null].filter(Boolean).join(" and ") : "";
  // "Tend this space now" runs at most once an hour (lib/brain/garden/now.ts): until then it is shown, not offered.
  const wait = last ? Math.ceil((last.startedAt.getTime() + TEND_NOW_FLOOR_MS - Date.now()) / 60_000) : 0;
  return (
    <p className="lib-scope">
      <span className="lib-part">
        {last ? `The gardener tended this space ${formatRelativeTime(last.at, { dateAfterDays: 7 })}${did ? ` and ${did}` : " and found nothing it could change by itself"}${last.status === "stopped" ? `, stopping early ${STOPPED[last.reason ?? ""] ?? "for now"}` : ""}. ` : "The gardener has not tended this space yet. "}
        {note.waiting > 0 && `${n(note.waiting, "suggestion waits", "suggestions wait")} for review. `}
        {note.off ? OFF_WORDS[note.off] : note.next && (note.next.getTime() <= Date.now() ? "It tends here shortly." : `Next ${formatRelativeTime(note.next, { dateAfterDays: 7 })}.`)}
      </span>
      {last && last.pages > 0 && (
        <span className="lib-part">
          <Link href={sessionHref(last.runId)}>What it changed</Link>, and undo it there.
        </span>
      )}
      {!note.off && viewer.role === "admin" && (
        <span className="lib-part">
          <TendNowButton spaceId={space.id} wait={wait > 0 ? `You can ask again in ${n(wait, "minute", "minutes")}.` : null} />
        </span>
      )}
    </p>
  );
}
