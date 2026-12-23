import { createElement, type ReactNode } from "react";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import type { FlowNode } from "@/packages/brand/react/FlowPath";
import { MergeText } from "./MergeText";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { stepDays, type SequenceDefinition, type SequenceStep, type SequenceStepKind } from "@/lib/outbound/definition";

export const STEP_ICON: Readonly<Record<SequenceStepKind, IconName>> = { email: "mail", call: "phone", linkedin: "user-plus", whatsapp: "message-circle", task: "square-check" };

export function stepTitle(step: SequenceStep): string {
  switch (step.kind) {
    case "email":
      return step.thread === "same" ? "Email, in the same thread" : step.subject?.trim() || "An email, not written yet";
    case "call":
      return "Call in Phone";
    case "linkedin":
      return step.action === "connect" ? "LinkedIn connection note, by hand" : "LinkedIn message, by hand";
    case "whatsapp":
      // Meta keeps no other name for a template, and its names are lowercase letters, digits and underscores
      // alone, so only underscores turn.
      return `WhatsApp: ${templateWords(step.template.name)}`;
    case "task":
      return step.words || "A task";
  }
}

const templateWords = (name: string) => {
  const words = name.replace(/_+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
};

// The first line that says something in words of its own (not a greeting, not merge fields alone), else
// the first line.
const firstLine = (text: string) => {
  const lines = text.split(/\n+/).map((l) => l.trim()).filter((l) => l && !/^hi\b/i.test(l));
  return lines.find((l) => /[a-z]{3}/i.test(l.replace(/\{\{[^}]*\}\}/g, ""))) ?? lines[0] ?? "";
};

export function stepDetail(step: SequenceStep): string {
  switch (step.kind) {
    case "email": {
      const versions = (step.variants?.length ?? 0) + 1;
      const line = firstLine(step.body) || "Nothing written yet";
      return versions > 1 ? `${versions} versions to try: ${line}` : line;
    }
    case "call":
      return step.note || "Only people with a number in Customers";
    case "linkedin":
      return step.text.replace(/^\s*hi\b[^,\n]*,\s*/i, "") || step.text || "Nothing written yet";
    case "whatsapp":
      return "Only people who agreed to hear from you there";
    case "task":
      return `Due within ${step.due_within_days === 1 ? "1 day" : `${step.due_within_days} days`}`;
  }
}

export function sequenceNodes(def: Pick<SequenceDefinition, "steps">, tone?: (step: SequenceStep) => "warning" | undefined): FlowNode[] {
  const days = stepDays(def);
  // Merge fields are chips, as the email editor draws them, never raw braces.
  return def.steps.map((s, i) => ({ id: s.id, icon: STEP_ICON[s.kind], kicker: `Day ${days[i]}`, title: stepTitle(s), detail: createElement(MergeText, { text: stepDetail(s) }), ...(tone?.(s) ? { tone: tone(s) } : {}) }));
}

const STEP_MARK: Partial<Record<SequenceStepKind, (size: number) => ReactNode>> = {
  linkedin: (size) => createElement(ServiceMark, { service: "linkedin", size }),
  whatsapp: (size) => createElement(ServiceMark, { service: "whatsapp", size }),
  call: (size) => createElement(ProductMark, { app: "cape", size, alt: "" }),
};

export function stepMark(kind: SequenceStepKind, size = 14): ReactNode {
  return STEP_MARK[kind]?.(size) ?? createElement(Icon, { name: STEP_ICON[kind], size });
}

export function sequenceReadNodes(def: Pick<SequenceDefinition, "steps">, tone?: (step: SequenceStep) => "warning" | undefined): FlowNode[] {
  return sequenceNodes(def, tone).map((node, i) => {
    const step = def.steps[i]!;
    const mark = STEP_MARK[step.kind]?.(18);
    return {
      ...node,
      ...(mark ? { mark } : {}),
      title: createElement(
        "span",
        { className: "growth-step-title" },
        createElement("span", { className: "growth-step-day" }, node.kicker),
        createElement("span", null, node.title),
      ),
    };
  });
}
