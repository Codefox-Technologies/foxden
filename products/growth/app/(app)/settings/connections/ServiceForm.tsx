"use client";

import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { PasswordInput } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export function CheckKey({ slot, check }: { slot: string; check: Run }) {
  const router = useRouter();
  return (
    <ActionForm
      action={check}
      onSuccess={(state) => {
        if (state.notice) toast(state.notice, { tone: "success" });
        router.refresh();
      }}
      footer={<SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Checking…">Check the key</SubmitButton>}
    >
      <input type="hidden" name="slot" value={slot} />
    </ActionForm>
  );
}

/** The key is write-only. Using another service stops the chosen one's accounts, so it asks for a tick. */
export function ServiceForm({ service, name, chosen, set, accounts = 0, leaving, choose, clear }: { service: string; name: string; chosen: boolean; set: boolean; /** The accounts added through it (the chosen one's). */ accounts?: number; leaving: { name: string; count: number } | null; choose: Run; clear: Run }) {
  const router = useRouter();
  const done = (state: ActionState) => {
    if (state.notice) toast(state.notice, { tone: "success" });
    router.refresh();
  };
  return (
    <div className="growth-stack">
      <ActionForm
        action={choose}
        onSuccess={done}
        footer={
          <FormActions>
            <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
              {chosen ? "Save" : `Use ${name}`}
            </SubmitButton>
          </FormActions>
        }
      >
        <input type="hidden" name="service" value={service} />
        <div className="growth-stack">
          <Field label={`${name} API key`} hint={chosen && set ? "Set. It is never shown again: type a new one to replace it, or leave it empty to keep it." : "Kept sealed, and never shown again."}>
            <PasswordInput name="secret" autoComplete="new-password" />
          </Field>
          {leaving ? <Checkbox name="stop_old" label={`Stop posting through ${leaving.name}`} description={`${leaving.count === 1 ? "Its one account stops" : `Its ${leaving.count} accounts stop`} posting until added again from ${name}, each saying why.`} /> : null}
        </div>
      </ActionForm>
      {chosen && set ? (
        // As deliberate as a switch: its accounts stop, so the person ticks that they do.
        <ActionForm className="growth-destination-foot" action={clear} onSuccess={done} footer={<FormActions><SubmitButton className={buttonClass({ variant: "danger" })} pendingLabel="Removing…">Remove {name}</SubmitButton></FormActions>}>
          <input type="hidden" name="slot" value="service" />
          {accounts ? <Checkbox name="stop_old" label={`Stop posting through ${name}`} description={`${accounts === 1 ? "Its one account stops" : `Its ${accounts} accounts stop`} posting until a service is chosen and ${accounts === 1 ? "it is" : "they are"} added again.`} /> : null}
        </ActionForm>
      ) : null}
    </div>
  );
}
