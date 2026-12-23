"use client";

import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;
type Option = { code: string; label: string };

function useDone() {
  const router = useRouter();
  return (state: ActionState) => {
    toast(state.notice ?? "Saved.", { tone: "success" });
    router.refresh();
  };
}

export function DefaultLanguageForm({ current, options, label, hint, save }: { current: string; options: Option[]; label: string; hint: string; save: Run }) {
  const done = useDone();
  return (
    <ActionForm action={save} onSuccess={done} footer={<FormActions><SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">Save</SubmitButton></FormActions>}>
      <Field label={label} hint={hint}>
        <Select name="language" defaultValue={current} search={false}>
          {options.map((o) => (
            <option key={o.code} value={o.code}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
    </ActionForm>
  );
}

export function TurnOnLanguageForm({ options, label, action, run }: { options: Option[]; label: string; action: string; run: Run }) {
  const done = useDone();
  return (
    <ActionForm action={run} onSuccess={done} footer={<FormActions><SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Turning on…">{action}</SubmitButton></FormActions>}>
      <Field label={label}>
        <Select name="language" defaultValue="" required>
          <option value="" disabled>
            Choose a language
          </option>
          {options.map((o) => (
            <option key={o.code} value={o.code}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
    </ActionForm>
  );
}

export function FooterWordsForm({ code, label, why, unsubscribe, hint, save, limits }: { code: string; label: string; why: string; unsubscribe: string; hint: string | null; save: Run; limits: { why: number; unsubscribe: number } }) {
  const done = useDone();
  return (
    <ActionForm action={save} onSuccess={done} footer={<FormActions><SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">Save</SubmitButton></FormActions>}>
      <input type="hidden" name="language" value={code} />
      <div className="growth-stack">
        <p className="growth-language-head">
          <strong>{label}</strong>
          {hint ? <span className="growth-muted">{hint}</span> : null}
        </p>
        <Field label="Why they get it">
          <Textarea name="why" defaultValue={why} maxLength={limits.why} rows={2} required />
        </Field>
        <Field label="The unsubscribe link's words">
          <Input name="unsubscribe" defaultValue={unsubscribe} maxLength={limits.unsubscribe} required />
        </Field>
      </div>
    </ActionForm>
  );
}

/** Refused, with what is written in it, while anything is. */
export function TurnOffLanguageForm({ code, label, run }: { code: string; label: string; run: Run }) {
  const done = useDone();
  return (
    <ActionForm action={run} onSuccess={done} footer={<SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Turning off…">{label}</SubmitButton>}>
      <input type="hidden" name="language" value={code} />
    </ActionForm>
  );
}
