/** A room's alert kinds in words, for its settings screen; imports nothing, so a browser may read it. */
import type { AlertKind } from "@/lib/db/schema/rooms";

export const ALERT_KINDS: readonly AlertKind[] = ["opened", "reading", "question"];

export const ALERT_WORDS: Record<AlertKind, { label: string; hint: string }> = {
  opened: { label: "Someone opens it for the first time", hint: "Once per person, after they have read for a few seconds, so a link scanner is not a reader." },
  reading: { label: "Someone is reading it again", hint: "Once per later visit, at the same point." },
  question: { label: "Someone asks a question", hint: "Every question, however little they read." },
};
