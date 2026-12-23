import type { CSSProperties } from "react";
import type { FlowNode } from "@/packages/brand/react/FlowPath";
import { Icon } from "@/packages/brand/react/icons";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { figure } from "@/lib/audience/words";
import type { Step } from "@/lib/journeys/definition";
import type { StepFigures } from "@/lib/journeys/results";
import { STEP_KINDS } from "@/lib/journeys/kinds";
import { ACTION_SKIP_WORDS, KIND_LABELS, laneWords, pathWords, stepWords, waitForLanes, type Names } from "@/lib/journeys/words";
import { OPENED_AT_LEAST } from "@/lib/tracking/words";
import { StepText } from "./StepText";
import { saysSame } from "./flow";

export interface StepNumbers {
  reached: number;
  hereNow: number;
  /** `of`: what its rates are out of, the copies delivered (else sent), as the step's own page says them. */
  email?: { sent: number; of: number; opened: number; clicked: number };
  branch?: { yes: number; no: number };
  split?: { a: number; b: number };
  /** What an action step came to: done, already so, waiting to go, passed over, failed. */
  action?: { done: number; unchanged: number; queued: number; skipped: number; failed: number; skippedWhy?: Array<{ words: string; n: number }> };
  wait?: { waiting: number };
}

export function numbersOf(steps: readonly StepFigures[] | undefined): Record<string, StepNumbers> {
  const out: Record<string, StepNumbers> = {};
  for (const st of steps ?? []) {
    out[st.stepId] = {
      reached: st.reached,
      hereNow: st.hereNow,
      ...(st.email
        ? {
            email: {
              sent: st.email.outcomes.sent,
              of: st.email.outcomes.delivered.n || st.email.outcomes.sent,
              opened: st.email.outcomes.opened.n,
              clicked: st.email.outcomes.clicked.byPerson,
            },
          }
        : {}),
      ...(st.branch ? { branch: { yes: st.branch.yes, no: st.branch.no } } : {}),
      ...(st.split ? { split: { a: st.split.lanes[0].reached, b: st.split.lanes[1].reached } } : {}),
      ...(st.action
        ? {
            action: {
              done: st.action.done,
              unchanged: st.action.unchanged,
              queued: st.action.queued,
              skipped: st.action.skippedTotal,
              failed: st.action.failed,
              skippedWhy: st.action.skipped.map((k) => ({ words: ACTION_SKIP_WORDS[k.detail] ?? "No reason was kept", n: k.n })),
            },
          }
        : {}),
      ...(st.wait ? { wait: { waiting: st.wait.waiting } } : {}),
    };
  }
  return out;
}

/** A share of `of`, as a whole percentage. */
const share = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 100) : 0);

export function HereNow({ n }: { n: number }) {
  return (
    <span className="growth-jn-here">
      <i aria-hidden="true" />
      <b>{figure(n)}</b> here
    </span>
  );
}

function emailBody(o: NonNullable<StepNumbers["email"]>) {
  const opened = share(o.opened, o.of);
  const clicked = share(o.clicked, o.of);
  return (
    <>
      <span className="growth-jn-stats">
        <span>
          <b>{figure(o.sent)}</b> sent
        </span>
        <span>
          <b>{opened}%</b> {OPENED_AT_LEAST.toLowerCase()}
        </span>
        <span>
          <b>{clicked}%</b> clicked
        </span>
      </span>
      <span className="growth-jn-bar" aria-hidden="true">
        <i style={{ "--growth-jn-share": `${opened}%` } as CSSProperties} />
        <em style={{ "--growth-jn-share": `${clicked}%` } as CSSProperties} />
      </span>
    </>
  );
}

/** Only the ones that happened; the people it passed over each say why. */
function actionBody(a: NonNullable<StepNumbers["action"]>) {
  const why = a.skipped > 0 && a.skippedWhy?.length ? a.skippedWhy : null;
  const parts = (
    [
      ["done", a.done],
      ["had it already", a.unchanged],
      ["still to go", a.queued],
      ["passed over", why ? 0 : a.skipped],
      ["failed", a.failed],
    ] as const
  ).filter(([, v]) => v > 0);
  if (!parts.length && !why) return undefined;
  return (
    <>
      {parts.length ? (
        <span className="growth-jn-stats">
          {parts.map(([w, v]) => (
            <span key={w}>
              <b>{figure(v)}</b> {w}
            </span>
          ))}
        </span>
      ) : null}
      {why?.map((k) => (
        <span key={k.words} className="growth-jn-why">
          <b>{figure(k.n)}</b> passed over: {k.words}
        </span>
      ))}
    </>
  );
}

const DEFAULT_LABELS: Record<Step["kind"], string> = { email: "", wait: "Wait", wait_for: "Wait until", branch: "If / else", split: "Split", tag: "Tag", topic_off: "Take off a topic", topic_on: "Put on a topic", field: "Set a field", notify: "Tell a member", fennec_task: "Task in Fennec", webhook: "Webhook", outreach: "Add to outreach", end: "End" };
const defaultLabel = (s: Step): string => DEFAULT_LABELS[s.kind];

export interface CanvasOptions {
  /** By step id; null on a journey that never started (no figures, no "here"). */
  numbers?: Readonly<Record<string, StepNumbers>> | null;
  tone?: (step: Step) => FlowNode["tone"];
  /**
   * Draw a "Finished" pill at the foot of each lane where the path ends in an if / else (the read-only
   * page).
   */
  feet?: boolean;
}

export function canvasNodes(steps: readonly Step[], names: Names, opts: CanvasOptions = {}, last = true): FlowNode[] {
  return steps.map((step, index) => {
    const n = opts.numbers?.[step.id];
    const words = stepWords(step, names);
    const base = {
      id: step.id,
      icon: STEP_KINDS[step.kind].icon,
      tone: opts.tone?.(step),
    };
    if (step.kind === "email") {
      return {
        ...base,
        shape: "card",
        markTone: "accent",
        // "Email" when the label only repeats the subject.
        kicker: step.subject && saysSame(step.label, step.subject) ? "Email" : step.label,
        title: step.subject || "No subject yet",
        body: n?.email && n.email.sent > 0 ? emailBody(n.email) : undefined,
      } satisfies FlowNode;
    }
    if (step.kind === "wait") {
      const waiting = n?.wait?.waiting ?? 0;
      return {
        ...base,
        shape: "pill",
        title: step.label !== defaultLabel(step) && step.label !== words ? step.label : words,
        badge: waiting > 0 ? <HereNow n={waiting} /> : undefined,
      } satisfies FlowNode;
    }
    if (step.kind === "tag" || step.kind === "topic_off" || step.kind === "topic_on" || step.kind === "field" || step.kind === "notify" || step.kind === "fennec_task" || step.kind === "webhook" || step.kind === "outreach") {
      return {
        ...base,
        shape: "card",
        // Fennec's own mark in place of the step's icon: one mark a card.
        ...(step.kind === "fennec_task" ? { icon: undefined, mark: <SuiteHead app="fennec" size={20} /> } : {}),
        // Its own name, unless what it does already says it: then the kind of step.
        kicker: step.label !== defaultLabel(step) && !saysSame(step.label, stepWords(step, names)) ? step.label : KIND_LABELS[step.kind],
        // A field by its name, a task's fields as chips: no stored key on the canvas.
        title: <StepText step={step} names={names} />,
        body: n?.action ? actionBody(n.action) : undefined,
      } satisfies FlowNode;
    }
    if (step.kind === "end") {
      return {
        ...base,
        shape: "pill",
        ends: true,
        title: step.label,
        badge: n && n.reached > 0 ? <b>{figure(n.reached)}</b> : undefined,
      } satisfies FlowNode;
    }
    const atEnd = last && index === steps.length - 1;
    const foot = (lane: Step[]) =>
      opts.feet && atEnd && lane[lane.length - 1]?.kind !== "end" ? (
        <span className="growth-jn-finished">
          <Icon name="flag" /> Finished
        </span>
      ) : undefined;
    const tag = (mark: "check" | "x" | "percent", label: string, count: number | undefined) => (
      <>
        <Icon name={mark} />
        {label}
        {count !== undefined ? <b>{figure(count)}</b> : null}
      </>
    );
    if (step.kind === "split") {
      const [a, b] = step.lanes;
      return {
        ...base,
        shape: "pill",
        title: step.label !== defaultLabel(step) ? step.label : words,
        lanes: [
          { id: `${step.id}:a`, label: pathWords(a), tag: tag("percent", pathWords(a), n?.split?.a), foot: foot(a.steps), nodes: canvasNodes(a.steps, names, opts, atEnd) },
          { id: `${step.id}:b`, label: pathWords(b), tag: tag("percent", pathWords(b), n?.split?.b), foot: foot(b.steps), nodes: canvasNodes(b.steps, names, opts, atEnd) },
        ],
      } satisfies FlowNode;
    }
    const lanes = step.kind === "wait_for" ? waitForLanes(step) : laneWords(step.condition);
    return {
      ...base,
      shape: "pill",
      title: step.label !== defaultLabel(step) ? step.label : words,
      lanes: [
        {
          id: `${step.id}:yes`,
          label: lanes.yes,
          tag: tag("check", lanes.yes, n?.branch?.yes),
          foot: foot(step.yes),
          nodes: canvasNodes(step.yes, names, opts, atEnd),
        },
        {
          id: `${step.id}:no`,
          label: lanes.no,
          tag: tag("x", lanes.no, n?.branch?.no),
          foot: foot(step.no),
          nodes: canvasNodes(step.no, names, opts, atEnd),
        },
      ],
    } satisfies FlowNode;
  });
}

export function triggerTitle(words: string): string {
  const rest = words.startsWith("Starts when ") ? words.slice("Starts when ".length) : words.startsWith("Starts ") ? words.slice("Starts ".length) : words;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}
