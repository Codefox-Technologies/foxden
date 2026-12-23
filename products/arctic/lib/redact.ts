import { withRemovedActionItem } from "./action-items";
import type { MeetingSummary } from "./types";

/**
 * Every edit names what it removes twice, by position and by the text the owner saw. When the two no longer
 * agree the answer is "stale", so a regenerated note can never lose the wrong line.
 */

export type Redaction =
  | { target: "transcript"; segIds: string[] }
  | { target: "notes"; line: number; text: string }
  | { target: "summary"; field: "tldr" }
  | { target: "summary"; field: "decisions" | "topics"; index: number; text: string }
  | { target: "summary"; field: "actionItems"; id: string };

/** One turn is a handful; this stops a runaway body. */
const MAX_SEGMENTS = 500;

/** Null when it is not valid. */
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
 * `text` is the raw source line, trimmed at the end as the parser trims. Null when that line is no longer
 * there.
 */
export function removeNotesLine(source: string, line: number, text: string): string | null {
  const lines = source.split("\n");
  if (line >= lines.length || lines[line].trimEnd() !== text) return null;
  lines.splice(line, 1);
  return lines.join("\n");
}

/** Null when it is not there. */
export function removeSummaryPart(
  summary: MeetingSummary,
  edit: Extract<Redaction, { target: "summary" }>,
): MeetingSummary | null {
  if (edit.field === "tldr") return summary.tldr ? { ...summary, tldr: "" } : null;
  if (edit.field === "actionItems") {
    const item = summary.actionItems.find((a) => a.id === edit.id);
    if (!item) return null;
    // Leaves a tombstone, so Enhance does not write it back.
    return withRemovedActionItem({ ...summary, actionItems: summary.actionItems.filter((a) => a !== item) }, item);
  }
  const list = summary[edit.field];
  if (list[edit.index] !== edit.text) return null;
  return { ...summary, [edit.field]: list.filter((_, i) => i !== edit.index) };
}

/**
 * Only the `done` tick on items that still exist. Every open tab saves the whole summary it holds, so taking
 * it as sent would let a stale tab restore what the owner removed.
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
