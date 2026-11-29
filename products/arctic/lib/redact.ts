import { withRemovedActionItem } from "./action-items";
import type { MeetingSummary } from "./types";

/**
 * The owner's "remove this part" action (beta), as pure edits.
 *
 * Every edit names the thing it removes twice: by position, and by the text
 * the owner was looking at. The server applies it only when the two still
 * agree, so a note that was regenerated (or a list that shifted) between the
 * page loading and the click can never lose the wrong line — it answers
 * "stale" and the page refetches instead.
 *
 * No DB, no React (the page imports the `Redaction` type only). The route
 * calls these; the tests pin them.
 */

export type Redaction =
  | { target: "transcript"; segIds: string[] }
  | { target: "notes"; line: number; text: string }
  | { target: "summary"; field: "tldr" }
  | { target: "summary"; field: "decisions" | "topics"; index: number; text: string }
  | { target: "summary"; field: "actionItems"; id: string };

/** Cap on segments per call: one turn is a handful; this stops a runaway body. */
const MAX_SEGMENTS = 500;

/** Validate an untrusted request body into a `Redaction`, or null. */
export function parseRedaction(raw: unknown): Redaction | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.target === "transcript") {
    if (!Array.isArray(r.segIds) || r.segIds.length === 0 || r.segIds.length > MAX_SEGMENTS) return null;
    if (!r.segIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 200)) return null;
    return { target: "transcript", segIds: r.segIds as string[] };
  }
  if (r.target === "notes") {
    if (!Number.isInteger(r.line) || (r.line as number) < 0 || typeof r.text !== "string") return null;
    return { target: "notes", line: r.line as number, text: r.text };
  }
  if (r.target === "summary") {
    if (r.field === "tldr") return { target: "summary", field: "tldr" };
    if (r.field === "decisions" || r.field === "topics") {
      if (!Number.isInteger(r.index) || (r.index as number) < 0 || typeof r.text !== "string") return null;
      return { target: "summary", field: r.field, index: r.index as number, text: r.text };
    }
    if (r.field === "actionItems" && typeof r.id === "string" && r.id) {
      return { target: "summary", field: "actionItems", id: r.id };
    }
  }
  return null;
}

/**
 * Drop one line of the AI notes. `text` is the raw source line as the client
 * parsed it (trailing whitespace trimmed, the same way the parser trims).
 * Returns null when that line is no longer there.
 */
export function removeNotesLine(source: string, line: number, text: string): string | null {
  const lines = source.split("\n");
  if (line >= lines.length || lines[line].trimEnd() !== text) return null;
  lines.splice(line, 1);
  return lines.join("\n");
}

/** Drop one part of the structured summary, or null when it is not there. */
export function removeSummaryPart(
  summary: MeetingSummary,
  edit: Extract<Redaction, { target: "summary" }>,
): MeetingSummary | null {
  if (edit.field === "tldr") return summary.tldr ? { ...summary, tldr: "" } : null;
  if (edit.field === "actionItems") {
    const item = summary.actionItems.find((a) => a.id === edit.id);
    if (!item) return null;
    // Tombstoned, so a re-run of Enhance does not write it back.
    return withRemovedActionItem({ ...summary, actionItems: summary.actionItems.filter((a) => a !== item) }, item);
  }
  const list = summary[edit.field];
  if (list[edit.index] !== edit.text) return null;
  return { ...summary, [edit.field]: list.filter((_, i) => i !== edit.index) };
}

/**
 * What a client's `summary` in a meeting PATCH is allowed to change: the
 * `done` tick on action items that still exist, and nothing else.
 *
 * Every open tab autosaves the whole summary it holds, so taking it verbatim
 * let any stale tab — a teammate's, or the owner's own second window — write
 * a removed decision or action item straight back. Ticking a box is the only
 * summary edit the UI makes; the rest of the summary is Enhance's and the
 * owner's redactions', so it is always kept from the server's copy.
 */
export function applySummaryPatch(
  current: MeetingSummary | null,
  incoming: MeetingSummary | null | undefined,
): MeetingSummary | null {
  if (!current || !incoming || !Array.isArray(incoming.actionItems)) return current;
  const done = new Map(
    incoming.actionItems
      .filter((a) => a && typeof a.id === "string" && typeof a.done === "boolean")
      .map((a) => [a.id, a.done]),
  );
  return {
    ...current,
    actionItems: current.actionItems.map((a) => (done.has(a.id) ? { ...a, done: done.get(a.id)! } : a)),
  };
}
