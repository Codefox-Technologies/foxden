import type { FlowNode } from "@/packages/brand/react/FlowPath";
import { createElement, type ReactNode } from "react";
import { StepText } from "./StepText";
import type { Step } from "@/lib/journeys/definition";
import { STEP_KINDS } from "@/lib/journeys/kinds";
import { laneWords, pathWords, stepWords, waitForLanes, type Names } from "@/lib/journeys/words";

/** Small words a step's name and its sentence may differ by without saying anything different. */
const FILLER = new Set(["a", "an", "the", "as", "to", "of", "on", "in", "field", "set", "tag", "it", "them", "their"]);
const said = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !FILLER.has(w));

/** The name then is not drawn again under its sentence ("Tag as onboarding" over "Tag onboarding"). */
export function saysSame(label: string, words: string): boolean {
  const named = said(label);
  const sentence = new Set(said(words));
  return named.length > 0 && named.every((w) => sentence.has(w));
}

export function flowNodes(steps: readonly Step[], names: Names, extra: (step: Step) => { aside?: ReactNode; href?: string; tone?: FlowNode["tone"] } = () => ({})): FlowNode[] {
  return steps.map((step) => {
    const words = stepWords(step, names);
    const node: FlowNode = {
      id: step.id,
      icon: STEP_KINDS[step.kind].icon,
      title: step.kind === "email" ? step.label : step.kind === "field" || step.kind === "fennec_task" ? createElement(StepText, { step, names }) : words,
      detail: step.kind === "email" ? (!step.subject ? "No subject yet" : step.subject === step.label ? undefined : `“${step.subject}”`) : step.label !== defaultLabel(step) && !saysSame(step.label, words) ? step.label : undefined,
      ...extra(step),
    };
    if (step.kind === "branch" || step.kind === "wait_for") {
      const lanes = step.kind === "wait_for" ? waitForLanes(step) : laneWords(step.condition);
      node.lanes = [
        { id: `${step.id}:yes`, label: lanes.yes, nodes: flowNodes(step.yes, names, extra) },
        { id: `${step.id}:no`, label: lanes.no, nodes: flowNodes(step.no, names, extra) },
      ];
    }
    if (step.kind === "split") {
      node.lanes = [
        { id: `${step.id}:a`, label: pathWords(step.lanes[0]), nodes: flowNodes(step.lanes[0].steps, names, extra) },
        { id: `${step.id}:b`, label: pathWords(step.lanes[1]), nodes: flowNodes(step.lanes[1].steps, names, extra) },
      ];
    }
    return node;
  });
}

const defaultLabel = (s: Step): string => DEFAULT_LABELS[s.kind];
const DEFAULT_LABELS: Record<Step["kind"], string> = { email: "", wait: "Wait", wait_for: "Wait until", branch: "If / else", split: "Split", tag: "Tag", topic_off: "Take off a topic", topic_on: "Put on a topic", field: "Set a field", notify: "Tell a member", fennec_task: "Task in Fennec", webhook: "Webhook", outreach: "Add to outreach", end: "End" };

