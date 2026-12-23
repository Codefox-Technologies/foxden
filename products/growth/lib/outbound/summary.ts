import { stepDays, type SequenceDefinition, type SequenceStep } from "./definition";
import { SEQUENCE_COPY } from "./words";

/** Client-safe. */
export function sequenceSummary(def: Pick<SequenceDefinition, "steps" | "mailbox_ids">): string {
  const days = stepDays(def);
  const n = def.steps.length;
  const span = n > 1 ? `Day 1 to Day ${days.at(-1)}` : "Day 1";
  const boxes = def.mailbox_ids.length === 0 ? "no mailbox yet" : def.mailbox_ids.length === 1 ? "from 1 mailbox" : `from ${def.mailbox_ids.length} mailboxes`;
  return `${n === 1 ? "1 step" : `${n} steps`}, ${span}, ${boxes}`;
}

export function stepLine(step: SequenceStep, day: number): string {
  const what = step.kind === "email" && step.thread === "same" ? "Email, same thread" : step.kind === "linkedin" && step.action === "message" ? "LinkedIn message, by hand" : SEQUENCE_COPY.kind[step.kind]!;
  return `${SEQUENCE_COPY.dayWord(day)}: ${what}`;
}
