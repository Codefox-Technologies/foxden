import type { IconName } from "@/packages/brand/react/icons";

export const OUTLINES: Array<{ title: string; hint: string; icon: IconName; markdown: string }> = [
  { title: "Meeting notes", icon: "notebook-pen", hint: "Who, what was decided, who does what", markdown: "## Attendees\n\n- \n\n## Agenda\n\n1. \n\n## Notes\n\n\n\n## Decisions\n\n- \n\n## Actions\n\n- [ ] \n" },
  { title: "Plan", icon: "target", hint: "Goal, scope, steps, risks", markdown: "## Goal\n\n\n\n## Scope\n\n**In:** \n\n**Out:** \n\n## Steps\n\n| Step | Owner | When |\n| --- | --- | --- |\n|  |  |  |\n\n## Risks\n\n- \n\n## Open questions\n\n- \n" },
  { title: "How-to guide", icon: "list-checks", hint: "Before you start, steps, if it goes wrong", markdown: "## When to use this\n\n\n\n## Before you start\n\n- \n\n## Steps\n\n1. \n2. \n3. \n\n## If something goes wrong\n\n- \n" },
  { title: "Decision", icon: "scale", hint: "Context, options, what was chosen and why", markdown: "## Context\n\n\n\n## Options\n\n1. \n2. \n\n## Decision\n\n\n\n## Why\n\n\n\n## What changes\n\n- \n" },
];

const named = (title: string) => title.replace(/\s+/g, " ").trim().toLocaleLowerCase("en-GB");

/**
 * One whose name a template already has is left out: the organisation's own template is the one meant to
 * be used.
 */
export function outlinesBeside(templates: ReadonlyArray<{ title: string }>): typeof OUTLINES {
  const taken = new Set(templates.map((t) => named(t.title)));
  return OUTLINES.filter((o) => !taken.has(named(o.title)));
}
