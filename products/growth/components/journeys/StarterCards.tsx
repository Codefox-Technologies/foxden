import NextLink from "next/link";
import type { ReactNode } from "react";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { buttonClass, Card } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { readDefinition, type Step } from "@/lib/journeys/definition";
import { STEP_KINDS } from "@/lib/journeys/kinds";
import { STARTER_IDS, STARTER_WORDS, starterDefinition, type JourneyStarterId } from "@/lib/journeys/starters";
import { laneWords, plainNames, stepWords, waitForLanes, type Names } from "@/lib/journeys/words";
import { TriggerMark } from "./TriggerMark";
import "./journeys.css";

function stepLine(s: Step, names: Names): string {
  if (s.kind === "email") return s.label;
  if (s.kind === "end") return "End";
  return stepWords(s, names);
}

const mark = (s: Step): ReactNode => (s.kind === "fennec_task" ? <SuiteHead app="fennec" size={14} /> : <Icon name={STEP_KINDS[s.kind].icon} size={14} />);

/**
 * An empty lane says where its people go: they finish when the split is the path's last step, else carry
 * on with the rest.
 */
const laneLine = (steps: readonly Step[], names: Names, last: boolean) => (steps.length ? steps.map((s) => stepLine(s, names)).join(", then ") : last ? "Nothing more, they finish" : "Carries on with the next step");

export function StarterSteps({ starter }: { starter: JourneyStarterId }) {
  const read = readDefinition(starterDefinition(starter, { topicId: null, senderId: null, timeZone: "UTC", tag: "customer" }));
  if ("error" in read) return null;
  const names = { ...plainNames(read.definition), topic: () => "a topic", zone: "your zone" };
  const lines: Array<{ key: string; mark: ReactNode; words: ReactNode; lane?: boolean }> = [];
  const all = read.definition.steps;
  for (const s of all) {
    const last = s === all[all.length - 1];
    if (s.kind === "branch" || s.kind === "wait_for") {
      if (s.kind === "wait_for") lines.push({ key: s.id, mark: mark(s), words: stepWords(s, names) });
      const lanes = s.kind === "wait_for" ? waitForLanes(s) : laneWords(s.condition);
      lines.push({ key: `${s.id}:yes`, mark: <Icon name="check" size={14} />, words: <><b>{lanes.yes}:</b> {laneLine(s.yes, names, last)}</>, lane: true });
      lines.push({ key: `${s.id}:no`, mark: <Icon name="x" size={14} />, words: <><b>{lanes.no}:</b> {laneLine(s.no, names, last)}</>, lane: true });
    } else if (s.kind === "split") {
      for (const l of s.lanes) lines.push({ key: `${s.id}:${l.key}`, mark: <Icon name="percent" size={14} />, words: <><b>{l.label}, {l.share}%:</b> {laneLine(l.steps, names, last)}</>, lane: true });
    } else lines.push({ key: s.id, mark: mark(s), words: stepLine(s, names) });
  }
  return (
    <ol className="growth-jn-starter-steps" aria-label={`${STARTER_WORDS[starter].name}, step by step`}>
      {lines.map((l) => (
        <li key={l.key} data-lane={l.lane || undefined}>
          <span className="growth-jn-starter-mark">{l.mark}</span>
          <span>{l.words}</span>
        </li>
      ))}
    </ol>
  );
}

export function StarterMark({ starter }: { starter: JourneyStarterId }) {
  const def = starterDefinition(starter, { topicId: null, senderId: null, timeZone: "UTC", tag: "customer" });
  return <TriggerMark trigger={def.trigger} size={32} />;
}

export function StarterCards() {
  return (
    <ul className="growth-journey-starters" aria-label="Start a journey from">
      {STARTER_IDS.map((id) => (
        <li key={id}>
          <Card className="growth-journey-starter">
            <CardHeader title={STARTER_WORDS[id].name} subtitle={STARTER_WORDS[id].about} ruled />
            <CardBody>
              <div className="growth-stack">
                <StarterSteps starter={id} />
                <span>
                  <NextLink className={buttonClass({ variant: id === "welcome" ? "primary" : "secondary", size: "sm" })} href={`/journeys?new=1&starter=${id}`}>
                    Start from this
                  </NextLink>
                </span>
              </div>
            </CardBody>
          </Card>
        </li>
      ))}
    </ul>
  );
}
