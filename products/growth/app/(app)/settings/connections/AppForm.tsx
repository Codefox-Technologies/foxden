"use client";

import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input, PasswordInput } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** The app's id is shown, never its secret, which is write-only. */
export function AppForm({ slot, state, idLabel, secretLabel, configLabel, save, check, clear }: { slot: string; state: { set: boolean; clientId: string | null; config: Record<string, unknown> }; idLabel?: string; secretLabel: string; configLabel?: string; save: Run; check: Run; clear: Run }) {
  const router = useRouter();
  const done = (state: ActionState) => {
    if (state.notice) toast(state.notice, { tone: "success" });
    router.refresh();
  };
  return (
    <div className="growth-stack">
      <ActionForm action={save} onSuccess={done} footer={<FormActions><SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">Save</SubmitButton></FormActions>}>
        <input type="hidden" name="slot" value={slot} />
        <div className="growth-stack">
          {idLabel ? (
            <Field label={idLabel}>
              <Input name="client_id" defaultValue={state.clientId ?? ""} autoComplete="off" spellCheck={false} />
            </Field>
          ) : null}
          {configLabel ? (
            <Field label={configLabel}>
              <Input name="config_id" defaultValue={typeof state.config.configId === "string" ? state.config.configId : ""} autoComplete="off" spellCheck={false} />
            </Field>
          ) : null}
          <Field label={secretLabel} hint={state.set ? "Set. It is never shown again: type a new one to replace it, or leave it empty to keep it." : "Kept sealed, and never shown again."}>
            <PasswordInput name="secret" autoComplete="new-password" />
          </Field>
        </div>
      </ActionForm>
      {state.set ? (
        <div className="growth-actions">
          <ActionForm action={check} onSuccess={done} footer={<SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Checking…">Check</SubmitButton>}>
            <input type="hidden" name="slot" value={slot} />
          </ActionForm>
          <ActionForm action={clear} onSuccess={done} footer={<SubmitButton className={buttonClass({ variant: "danger", size: "sm" })} pendingLabel="Removing…">Remove</SubmitButton>}>
            <input type="hidden" name="slot" value={slot} />
          </ActionForm>
        </div>
      ) : null}
    </div>
  );
}
