import Link from "next/link";
import type { ReactNode } from "react";
import { Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import type { Description } from "@/lib/automations/view/describe";
import type { Flow, PolicyPin } from "@/lib/automations/view/review";
import type { RunNodeView } from "@/lib/automations/engine/runs";
import { actionLabel, AI_TASKS, AUTOMATION_STATE, runState, stepLine } from "@/lib/ui/automations";
import { AiMark, AiPipe } from "./AiFlow";
import "./automations.css";

/**
 * Hook-free, so server components can render these. Every record they link to was already filtered for the
 * reader by the read service.
 */

export function StateChip({ state }: { state: string }) {
  const s = runState(state);
  return <Chip tone={s.tone}>{s.label}</Chip>;
}

export function AutomationChip({ state }: { state: string }) {
  const s = AUTOMATION_STATE[state] ?? { label: state, tone: "neutral" as const };
  return <Chip tone={s.tone}>{s.label}</Chip>;
}

export function Sentence({ d }: { d: Description }) {
  let n = 0;
  return (
    <ol className="wl-auto-sentence" aria-label="What it does">
      <li><span className="wl-auto-tag" data-tone="accent" data-clause="when">When</span><span>{d.trigger}</span></li>
      {d.conditions && <li><span className="wl-auto-tag" data-clause="if">Only if</span><span>{d.conditions}</span></li>}
      {d.actions.map((a, i) => (
        <li key={i} style={{ ["--depth" as string]: a.depth }}>
          <span className="wl-auto-tag" data-clause="then">{a.kind === "else" || a.kind === "timeout" ? "" : a.depth ? "" : `${++n}`}</span>
          <span>{a.text}</span>
        </li>
      ))}
    </ol>
  );
}

export function Diff({ diff }: { diff: { added: string[]; removed: string[] } }) {
  if (!diff.added.length && !diff.removed.length) return <p className="wl-muted">What it does doesn't change.</p>;
  return (
    <ul className="wl-auto-diff" aria-label="Changes">
      {diff.removed.map((l, i) => <li key={`d${i}`} data-change="del" data-sign="−"><span className="fx-sr-only">Removed: </span>{l}</li>)}
      {diff.added.map((l, i) => <li key={`a${i}`} data-change="add" data-sign="+"><span className="fx-sr-only">Added: </span>{l}</li>)}
    </ul>
  );
}

/** `externalSend`: whether this automation may send AI text now, null before publish. */
export function Flows({ flows, externalSend = null }: { flows: Flow[]; externalSend?: boolean | null }) {
  if (!flows.length) return <p className="wl-muted">Nothing it reads leaves the boards it comes from.</p>;
  const steps = new Map<string, { task: string; tier: string; inputs: string[]; provider: string; target: string }>();
  for (const f of flows) {
    if (!f.ai || f.ai.leg === "send") continue;
    const s = steps.get(f.ai.step) ?? { task: f.ai.task, tier: f.ai.tier, inputs: f.ai.inputs, provider: f.ai.provider, target: "" };
    if (f.ai.leg === "target") s.target = f.ai.target.replace(/`/g, "");
    steps.set(f.ai.step, s);
  }
  const rest = flows.filter((f) => !f.ai || f.ai.leg === "send");
  const taskWord = (t: string) => AI_TASKS.find(([k]) => k === t)?.[1] ?? t;
  return (
    <>
      {steps.size > 0 && (
        <ul className="sx-ai-flows" aria-label="AI steps">
          {[...steps].map(([name, s]) => (
            <li key={name} className="sx-ai-flow">
              <div className="sx-ai-flow-head"><AiMark label={name} /><strong>{taskWord(s.task)}</strong><span className="wl-muted">on the {s.tier} model · its answer is outside data, never configuration</span></div>
              <AiPipe inputs={s.inputs} provider={s.provider} target={s.target} />
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <ul className="wl-auto-flows" aria-label="Information flows">
          {rest.map((f, i) => (
            <li key={i} className="wl-auto-flow" data-cross={f.crossAudience} data-ai={f.ai?.leg}>
              <span>{codeSpans(f.text)}</span>
              {f.ai?.leg === "send"
                ? <Chip tone={externalSend ? "success" : "warning"}>{externalSend ? "Allowed: opted in" : externalSend === false ? "Refused until a manager opts in" : "Needs the external-send opt-in"}</Chip>
                : f.kind === "ai" ? <Chip tone="accent">Model output</Chip>
                : f.unverified && <Chip tone="warning">Unverified sender data</Chip>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function codeSpans(text: string) {
  return text.split(/(`[^`]+`)/g).map((part, i) => (part.startsWith("`") && part.endsWith("`") ? <code key={i}>{part.slice(1, -1)}</code> : part));
}

export function Pins({ pins }: { pins: PolicyPin[] }) {
  if (!pins.length) return null;
  return <ul className="wl-auto-flows" aria-label="Approval policy versions">{pins.map((p, i) => <li key={i} className="wl-auto-flow" data-cross="true">{p.text}</li>)}</ul>;
}

export function RunSteps({ nodes, resend }: { nodes: RunNodeView[]; resend?: (effectId: string) => ReactNode }) {
  if (!nodes.length) return <EmptyState bare title="No step has run yet" />;
  return (
    <ol className="wl-auto-steps">
      {nodes.map((n, i) => (
        <li key={`${n.nodeId}:${n.iteration}`} className="wl-auto-step" data-tone={runState(n.effect?.state === "uncertain" ? "uncertain" : n.state).tone}>
          <span className="wl-auto-step-n" aria-hidden="true">{i + 1}</span>
          <span className="wl-auto-step-kind">{actionLabel(n.kind)}{n.iteration ? ` (item ${n.iteration + 1})` : ""}</span>
          <span className="wl-auto-step-line">
            {n.error ? n.error.message : stepLine(n.kind, n.output)}
            {typeof n.output?.recordId === "string" && <> · <Link href={`/records/${n.output.recordId}`}>open record</Link></>}
            {typeof n.output?.createdRecordId === "string" && <> · <Link href={`/records/${n.output.createdRecordId}`}>the new record</Link></>}
          </span>
          <span className="wl-auto-step-meta">
            {n.effect && n.effect.guarantee !== "exactly_once" && <span className="wl-muted">{n.effect.guarantee.replace(/_/g, " ")}</span>}
            <StateChip state={n.effect?.state === "uncertain" ? "uncertain" : n.state} />
            {n.effect?.state === "uncertain" && resend?.(n.effect.id)}
          </span>
        </li>
      ))}
    </ol>
  );
}
