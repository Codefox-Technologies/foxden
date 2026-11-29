import type { StepView } from "@/lib/rooms/gate/engine";
import type { StepState } from "@/lib/rooms/gate/steps/step";
import g from "./gate.module.css";

/** Where a visitor stands at one step, in a few words (`current`: it is the one they are on). */
export function stepWords(s: StepState, current = false): string {
  switch (s.state) {
    case "done":
      return "Done";
    case "todo":
      return current ? "Your turn" : "Later";
    case "waiting":
      return s.on ? `Waiting for ${s.on}` : "Waiting";
    case "refused":
      return "Not let in";
    case "locked":
      return s.why === "unconfirmed" ? "Could not be confirmed just now" : s.why === "unavailable" ? "Could not be checked just now" : s.why === "not-connected" ? "Cannot be taken here yet" : "Not ready yet";
  }
}

const Check = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12.5 10 17 19 7" />
  </svg>
);

/** Every step of a room's gate and where the visitor stands at each, in the order they take them. */
export function GateProgress({ steps, current }: { steps: StepView[]; current: string | null }) {
  return (
    <section aria-labelledby="gate-steps" className={g.progress}>
      <h2 id="gate-steps" className={g.progressTitle}>All the steps</h2>
      <ol className={g.steps}>
        {steps.map((s, n) => (
          <li key={s.step.id} className={g.step} data-state={s.state.state} aria-current={s.step.id === current ? "step" : undefined}>
            <span className={g.mark} aria-hidden="true">{s.state.state === "done" ? <Check /> : n + 1}</span>
            <span className={g.stepText}>
              <span className={g.stepTitle}>{s.title}</span>
              <span className={g.stepState}>{stepWords(s.state, s.step.id === current)}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
