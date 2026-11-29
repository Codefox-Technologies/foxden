import { AlertTriangle, Check, Clock, Loader2, PhoneOff } from "lucide-react";
import type { CallProcessingState } from "@/modules/calls/status";

/**
 * The per-call progress indicator on the Call Activity list: a status chip and,
 * while a call is still moving through the pipeline, a thin stage-progress bar
 * with a rough ETA. Presentational only — the state/percent/eta are derived
 * server-side in `deriveCallProcessing`; the label + ETA text are passed in
 * already translated.
 */
const TONE: Record<CallProcessingState, { chip: string; bar: string; Icon: typeof Check; spin?: boolean }> = {
  transcribing: { chip: "bg-info-100 text-info-700", bar: "bg-info-500", Icon: Loader2, spin: true },
  analyzing: { chip: "bg-info-100 text-info-700", bar: "bg-info-500", Icon: Loader2, spin: true },
  queued: { chip: "bg-accent-100 text-accent-700", bar: "bg-accent-500", Icon: Clock },
  ready: { chip: "bg-success-100 text-success-700", bar: "bg-success-500", Icon: Check },
  unavailable: { chip: "bg-danger-100 text-danger-700", bar: "bg-danger-500", Icon: AlertTriangle },
  no_recording: { chip: "bg-secondary text-muted-foreground", bar: "bg-muted-foreground", Icon: PhoneOff },
};

const IN_FLIGHT = new Set<CallProcessingState>(["queued", "transcribing", "analyzing"]);

export function CallStatusBadge({
  state,
  percent,
  label,
  eta,
}: {
  state: CallProcessingState;
  percent: number;
  label: string;
  eta: string | null;
}) {
  const tone = TONE[state];
  const inFlight = IN_FLIGHT.has(state);
  return (
    <div className="mt-1">
      <span
        className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-xs font-medium ${tone.chip}`}
      >
        <tone.Icon className={`size-3 ${tone.spin ? "animate-spin" : ""}`} aria-hidden="true" />
        {label}
        {inFlight && eta ? <span className="opacity-70">· {eta}</span> : null}
      </span>
      {inFlight ? (
        <div className="mt-1 h-1 w-full max-w-[150px] overflow-hidden rounded-full bg-secondary">
          <div
            className={`h-full rounded-full ${tone.bar}`}
            style={{
              width: `${Math.max(5, Math.min(100, percent))}%`,
              transition: "width var(--fx-motion-slow) var(--fx-ease)",
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
