import { formatDuration } from "@codefox/shared/format";
import type { TimelineEntry } from "@/lib/rooms/visits/activity";

/** What happened in a room, as a line after the person's name: the side panel's and the full report's. */
export const EVENT_WORDS: Record<TimelineEntry["kind"], (e: TimelineEntry) => string> = {
  visit: (e) => `opened the room${e.item ? `, on ${e.item}` : ""}`,
  download: (e) => `downloaded ${e.item ?? "a file"}`,
  question: (e) => `asked a question${e.item ? ` on ${e.item}` : ""}`,
  end: (e) => (e.seconds ? `left after reading for ${formatDuration(e.seconds)}` : "left without reading"),
  accept: () => "accepted the terms",
};
