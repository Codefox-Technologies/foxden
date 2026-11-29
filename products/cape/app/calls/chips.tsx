import { aiChip, type CallAiView } from "@/lib/ai/words";
import { Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Dot } from "@/packages/brand/react/Marks";
import { type CallSummary, outcomeLabel, recordingLabel } from "./types";
import styles from "./Calls.module.css";

/** A call's outcome as a word on a chip: resolved in the accent, the rest quiet (the showroom's Cape calls). No outcome is plain muted text. */
export function OutcomeChip({ outcome, label }: { outcome: string | null; label?: string | null }) {
  if (!outcome) return <span className={styles.muted}>No outcome</span>;
  return <Chip size="sm" tone={outcome === "resolved" ? "accent" : "quiet"}>{outcomeLabel(outcome, label)}</Chip>;
}

/** Where a call's recording stands: ready to play, still capturing (a live light), on its way, failed, or gone. */
export function RecordingChip({ recording }: { recording: CallSummary["recording"] }) {
  const label = recordingLabel(recording), state = recording?.importState;
  if (state === "imported") return <Chip size="sm" tone="accent" icon={<Icon name="disc-3" size={12} />}>{label}</Chip>;
  if (state === "capturing") return <Chip size="sm" tone="quiet"><Dot tone="success">{label}</Dot></Chip>;
  if (state === "pending") return <Chip size="sm" tone="quiet">{label}</Chip>;
  if (state === "failed") return <Chip size="sm" tone="danger">{label}</Chip>;
  return <span className={styles.muted}>{label}</span>;
}

/** Plan 05 A1: where a call stands with AI — a transcript ready, at work (a live light), queued or not sent, or failed —
 * the state on the chip and its reason beside it, so a long reason wraps as text. Its text is `aiChipText`, word for word,
 * for a screen reader and the checks. */
export function AiChip({ ai: state }: { ai: CallAiView }) {
  const { tone, label, detail } = aiChip(state);
  const chip = tone === "accent" ? <Chip size="sm" tone="accent" icon={<Icon name="file-text" size={12} />}>{label}</Chip>
    : tone === "live" ? <Chip size="sm" tone="quiet"><Dot tone="success">{label}</Dot></Chip>
    : <Chip size="sm" tone={tone === "danger" ? "danger" : "quiet"}>{label}</Chip>;
  return <span className={styles.ai} data-ai={state.state}>{chip}{detail && <span className={styles.muted}>{` · ${detail}`}</span>}</span>;
}

/** The recording chip and, once the call has a segment, the AI chip beside it. */
export function RecordingChips({ call }: { call: CallSummary }) {
  return call.ai ? <span className={styles.chips}><RecordingChip recording={call.recording} /><AiChip ai={call.ai} /></span> : <RecordingChip recording={call.recording} />;
}
