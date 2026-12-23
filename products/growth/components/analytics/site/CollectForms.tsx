"use client";

import { useState, useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Switch } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { TagInput } from "@/packages/brand/react/TagInput";
import { toast } from "@/packages/brand/react/Toaster";

type Save = (input: Record<string, unknown>) => Promise<ActionState>;

/** A person's change, never held. */
export function CollectSwitch({ name, label, description, checked, save, readOnly }: { name: string; label: string; description: string; checked: boolean; save: Save; readOnly: boolean }) {
  const [on, setOn] = useState(checked);
  const [pending, start] = useTransition();
  return (
    <Switch
      label={label}
      description={description}
      checked={on}
      disabled={readOnly}
      readOnly={pending}
      onCheckedChange={(next) => {
        setOn(next);
        start(async () => {
          const done = await answerOf(save({ [name]: next }));
          if (done.error) {
            setOn(!next);
            toast(done.error, { tone: "danger" });
          } else toast(done.notice ?? "Saved", { tone: "success" });
        });
      }}
    />
  );
}

export function FileEndings({ label, value, save, readOnly }: { label: string; value: readonly string[]; save: Save; readOnly: boolean }) {
  const [endings, setEndings] = useState<string[]>([...value]);
  const [pending, start] = useTransition();
  const saveEndings = () =>
    start(async () => {
      const done = await answerOf(save({ file_endings: endings }));
      toast(done.error ?? done.notice ?? "Saved", { tone: done.error ? "danger" : "success" });
    });
  return (
    <div className="growth-stack">
      <Field label={label}>
        <TagInput value={endings} onValueChange={(v) => setEndings(v.map((e) => e.trim().toLowerCase().replace(/^\./, "")).filter(Boolean))} max={30} readOnly={readOnly} />
      </Field>
      {readOnly ? null : (
        <FormActions>
          <Button variant="secondary" loading={pending} onClick={saveEndings}>
            Save endings
          </Button>
        </FormActions>
      )}
    </div>
  );
}
