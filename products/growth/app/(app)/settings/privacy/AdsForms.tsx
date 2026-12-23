"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Switch } from "@/packages/brand/react/Choice";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;
type SwitchRun = (input: Record<string, boolean>) => Promise<ActionState>;

export function AdsSwitch({ name, label, description, checked, save, readOnly }: { name: string; label: string; description?: string; checked: boolean; save: SwitchRun; readOnly: boolean }) {
  const router = useRouter();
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
          } else {
            toast(done.notice ?? "Saved.", { tone: "success" });
            router.refresh();
          }
        });
      }}
    />
  );
}

function Saved({ save, children }: { save: Run; children: ReactNode }) {
  const router = useRouter();
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        toast(state.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
            Save
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">{children}</div>
    </ActionForm>
  );
}

/** Clearing the words puts back the default in the company's name. */
export function QuestionForm({ words, save }: { words: string; save: Run }) {
  return (
    <Saved save={save}>
      <Field label="The words" hint="Name each ad platform you use. Clear the words to put back the default, in your company's name.">
        <Textarea name="question" defaultValue={words} maxLength={500} showCount autoGrow />
      </Field>
    </Saved>
  );
}

/** Who may be sent, for audiences and for conversions: the three rules, the strictest first. */
export function RulesForm({ audience, conversion, rules, save }: { audience: string; conversion: string; rules: Array<{ value: string; label: string }>; save: Run }) {
  return (
    <Saved save={save}>
      <Field label="Audiences">
        <Select name="audience_rule" defaultValue={audience}>
          {rules.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Conversions">
        <Select name="conversion_rule" defaultValue={conversion}>
          {rules.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Select>
      </Field>
    </Saved>
  );
}
