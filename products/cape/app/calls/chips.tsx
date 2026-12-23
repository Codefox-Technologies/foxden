import { aiChip, type CallAiView } from "@/lib/ai/words";
import { Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Dot } from "@/packages/brand/react/Marks";
import { type CallSummary, outcomeLabel } from "./types";
import { callResult } from "./results";
import styles from "./Calls.module.css";

export function OutcomeChip({ outcome, label }: { outcome: string | null; label?: string | null }) {
  if (!outcome) return <span className={styles.muted}>No outcome</span>;
  return <Chip size="sm" tone={outcome === "resolved" ? "accent" : "quiet"}>{outcomeLabel(outcome, label)}</Chip>;
}

export function ResultChip({ call }: { call: Pick<CallSummary, "state" | "outcome" | "outcomeLabel"> }) {
  const result = callResult(call);
  if (result === "open") return <span className={styles.muted}>No outcome</span>;
  const tone = result === "answered" ? "success" : result === "missed" ? "warning" : "quiet";
  return <Chip size="sm" tone={tone}>{outcomeLabel(call.outcome, call.outcomeLabel)}</Chip>;
}

/** The chip's text is `aiChipText`, word for word, for a screen reader and the checks. */
export function AiChip({ ai: state }: { ai: CallAiView }) {
  const { tone, label, detail } = aiChip(state);
  const chip = tone === "accent" ? <Chip size="sm" tone="accent" icon={<Icon name="file-text" size={12} />}>{label}</Chip>
    : tone === "live" ? <Chip size="sm" tone="quiet"><Dot tone="success">{label}</Dot></Chip>
    : <Chip size="sm" tone={tone === "danger" ? "danger" : "quiet"}>{label}</Chip>;
  return <span className={styles.ai} data-ai={state.state}>{chip}{detail && <span className={styles.muted}>{` · ${detail}`}</span>}</span>;
}

