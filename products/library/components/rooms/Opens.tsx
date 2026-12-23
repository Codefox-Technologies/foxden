"use client";

import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { APPROVAL_KIND, itemOpens, NDA_KINDS, opensWords, type ItemOpens } from "@/lib/rooms/gate/opens";

/**
 * An item opens now, or after one of the room's own steps. While the room has no NDA or approval step,
 * choosing one adds it (`setItemOpens`).
 */

export interface OpensStepRef {
  id: string;
  kind: string;
  title: string;
}

interface Choice {
  value: string;
  label: string;
}

/** While the room has no such step, an NDA or an approval is offered too, and adds that step to Access. */
export function opensChoices(item: { gated: boolean; opensAfterStepId: string | null }, steps: readonly OpensStepRef[]): { opens: ItemOpens; value: string; choices: Choice[]; words: string } {
  const opens = itemOpens(item, steps);
  const choices: Choice[] = [
    { value: "now", label: "Straight away" },
    ...steps.map((s) => ({ value: `step:${s.id}`, label: `After: ${s.title}` })),
    ...(steps.some((s) => NDA_KINDS.includes(s.kind)) ? [] : [{ value: "nda", label: "After they accept an NDA (adds a step in Share)" }]),
    ...(steps.some((s) => s.kind === APPROVAL_KIND) ? [] : [{ value: "approval", label: "After you let them in (adds a step in Share)" }]),
  ];
  const value = opens.kind === "now" ? "now" : opens.kind === "nobody" ? "" : `step:${opens.step.id}`;
  return { opens, value, choices, words: opensWords(opens, (s) => steps.find((x) => x.id === s.id)?.title ?? "a step") };
}

export function OpensField({ item, steps }: { item: { gated: boolean; opensAfterStepId: string | null }; steps: readonly OpensStepRef[] }) {
  const { opens, value, choices } = opensChoices(item, steps);
  return (
    <Field label="Opens" hint={opens.kind === "nobody" ? "Locked for everyone: no step opens it. Choose when it opens." : "Straight away, or after one of the room's steps."}>
      <Select name="opens" defaultValue={value || "now"}>
        {choices.map((c) => (
          <option key={c.value} value={c.value}>{c.label}</option>
        ))}
      </Select>
      <input type="hidden" name="opensWas" value={value} />
    </Field>
  );
}
