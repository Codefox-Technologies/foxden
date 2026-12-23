import { stepDays, type SequenceDefinition } from "@/lib/outbound/definition";
import { MergeText } from "./MergeText";
import { stepDetail, stepMark, stepTitle } from "./flow";

/**
 * Plain rows, not boxes: nothing about the steps can be changed here, and a box would promise a press
 * that does nothing.
 */
export function StepList({ def, label }: { def: Pick<SequenceDefinition, "steps">; label: string }) {
  const days = stepDays(def);
  return (
    <ol className="growth-step-list" aria-label={label}>
      {def.steps.map((step, i) => (
        <li key={step.id}>
          <span className="growth-step-list-day">{`Day ${days[i]}`}</span>
          <span className="growth-step-list-mark">{stepMark(step.kind, 18)}</span>
          <span className="growth-step-list-words">
            <span className="growth-step-list-title">{stepTitle(step)}</span>
            <span className="growth-step-list-detail">
              <MergeText text={stepDetail(step)} />
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}
