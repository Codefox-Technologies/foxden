"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Picker } from "@/packages/brand/react/Picker";
import { toast } from "@/packages/brand/react/Toaster";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** A thing already in another live plan cannot be chosen; the action refuses it too. */
export function AddThing({ action, options, words }: { action: Action; options: Array<{ value: string; label: string; hint: string; disabledReason?: string }>; words: { label: string; placeholder: string; none: string; button: string } }) {
  const [thing, setThing] = useState("");
  return (
    <ActionForm action={action} messageAt="start" className="growth-plan-add" onSuccess={(state) => {
        toast(state.notice ?? "Added to the plan.", { tone: "success" });
        setThing("");
      }}>
      <Field label={words.label}>
        <Picker
          value={thing}
          onValueChange={setThing}
          options={options.map((o) => ({ value: o.value, label: o.label, hint: o.disabledReason ?? o.hint, disabled: Boolean(o.disabledReason), disabledReason: o.disabledReason }))}
          search
          placeholder={words.placeholder}
          emptyText={words.none}
        />
      </Field>
      <input type="hidden" name="thing" value={thing} />
      <Button type="submit" variant="secondary" disabled={!thing}>
        {words.button}
      </Button>
    </ActionForm>
  );
}
