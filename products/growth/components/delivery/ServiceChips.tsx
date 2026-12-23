import { Chip } from "@/packages/brand/react/controls";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import type { ServiceView } from "@/lib/delivery/views";
import { STATE_WORDS, USE_WORDS } from "@/lib/delivery/words";

export function ServiceChips({ view }: { view: ServiceView }) {
  const state = STATE_WORDS[view.state];
  return (
    <span className="growth-chips">
      {view.use ? (
        <Chip size="sm" tone={USE_WORDS[view.use].tone}>
          {USE_WORDS[view.use].label}
        </Chip>
      ) : null}
      {view.notSetUp ? (
        <Chip size="sm" tone="quiet">
          Not set up
        </Chip>
      ) : view.state === "resting" && view.restingUntil ? (
        <Chip size="sm" tone="warning">
          Resting until{" "}
          <LocalTime at={view.restingUntil.toISOString()} format="time" />
        </Chip>
      ) : (
        <Chip size="sm" tone={state.tone}>
          {state.label}
        </Chip>
      )}
    </span>
  );
}
