"use client";

import { useTransition } from "react";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Menu, MenuButton, MenuContent, MenuRadioGroup, MenuRadioItem } from "@/packages/brand/react/Popover";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { StateChip } from "@/components/StateChip";
import { APPROVAL_KIND, itemOpens, NDA_KINDS, opensWords, type ItemOpens } from "@/lib/rooms/gate/opens";
import { setItemOpensAction } from "@/app/(app)/rooms/[id]/builder-actions";
import { caught } from "./failed";

/**
 * An item's one "Opens" choice (rooms redesign §4; one name for the lock, critique round 3): now, or after one of the
 * room's own steps by its title in Access. While the room has no NDA or approval step, choosing one adds it
 * (`setItemOpens`): an NDA step with terms to read and change, an approval step at the end. The row's control is the den library's `MenuButton`; the
 * item dialog's is a field.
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

/**
 * The choices, and the one the item holds now: now, or after one of the room's own steps, each by the title Access
 * gives it; and, while the room has none, an NDA or your approval, which adds that step to Access.
 */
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

/** The row's control: "Opens: After: Accept the terms", a menu of the choices. */
export function OpensMenu({ roomId, itemId, title, item, steps, disabled }: { roomId: string; itemId: string; title: string; item: { gated: boolean; opensAfterStepId: string | null }; steps: readonly OpensStepRef[]; disabled?: boolean }) {
  const [pending, start] = useTransition();
  const { opens, value, choices, words } = opensChoices(item, steps);
  const choose = (next: string) =>
    next !== value &&
    start(async () => {
      const done = await caught("That did not change", setItemOpensAction(roomId, itemId, next));
      if (!done) return;
      if (done.error) toastError("That did not change", new Error(done.error));
      else if (done.notice) toast(done.notice, { tone: "success" });
    });
  return (
    <span className="lib-opens">
      {opens.kind === "nobody" && <StateChip state="danger">Locked for everyone</StateChip>}
      <Menu>
        <MenuButton
          label={
            <>
              Opens<span className="fx-sr-only"> for {title}: </span>
            </>
          }
          value={opens.kind === "nobody" ? "Choose" : words}
          size="sm"
          disabled={disabled || pending}
        />
        <MenuContent aria-label={`When ${title} opens`}>
          <MenuRadioGroup aria-label="Opens" value={value} onValueChange={choose}>
            {choices.map((c) => (
              <MenuRadioItem key={c.value} value={c.value}>
                {c.label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
    </span>
  );
}

/** The item dialog's "Opens", first of its controls, saved with the rest of the dialog. */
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
