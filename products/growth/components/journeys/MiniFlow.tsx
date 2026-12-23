import "./journeys.css";
import type { JourneyDefinition, Step } from "@/lib/journeys/definition";

/** Decorative: the row beside it says what it is. */
export function MiniFlow({ definition }: { definition: JourneyDefinition | null }) {
  const steps = definition?.steps ?? [];
  const split = steps.findIndex((s) => s.kind === "branch" || s.kind === "split");
  const before = (split >= 0 ? steps.slice(0, split) : steps).slice(0, split >= 0 ? 1 : 2);
  return (
    <span className="growth-mini-flow" aria-hidden="true">
      <i data-k="start" />
      {before.map((s) => (
        <i key={s.id} data-k={kindOf(s)} />
      ))}
      {split >= 0 ? (
        <span className="growth-mini-flow-split">
          <i data-k="email" />
          <i data-k="email" />
        </span>
      ) : null}
    </span>
  );
}

const kindOf = (s: Step) => (s.kind === "email" ? "email" : "pill");
