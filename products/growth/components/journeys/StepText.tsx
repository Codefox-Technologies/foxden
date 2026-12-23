import { Fragment, type ReactNode } from "react";
import { Chip } from "@/packages/brand/react/controls";
import type { Step } from "@/lib/journeys/definition";
import { fieldScreenWords, stepWords, TASK_FIELD, TASK_FIELD_WORDS, type Names } from "@/lib/journeys/words";

/** Each field is a chip naming the value, never the raw braces. The tools keep the stored text. */
export function TaskFieldText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(TASK_FIELD)) {
    if (m.index! > at) parts.push(<Fragment key={`t${at}`}>{text.slice(at, m.index)}</Fragment>);
    const label = TASK_FIELD_WORDS[m[1]!]!;
    parts.push(
      <Chip key={`f${m.index}`} tone="accent" size="sm" className="growth-merge" title={label}>
        {label}
      </Chip>,
    );
    at = m.index! + m[0].length;
  }
  if (at < text.length) parts.push(<Fragment key={`t${at}`}>{text.slice(at)}</Fragment>);
  return <>{parts}</>;
}

export function StepText({ step, names }: { step: Step; names: Names }) {
  if (step.kind === "field") return <>{fieldScreenWords(step.attribute_key, step.set)}</>;
  if (step.kind === "fennec_task" && step.title) {
    const words = stepWords(step, names);
    const at = words.indexOf(`"${step.title}"`);
    if (at >= 0)
      return (
        <>
          {words.slice(0, at)}“<TaskFieldText text={step.title} />”
        </>
      );
  }
  return <>{stepWords(step, names)}</>;
}
