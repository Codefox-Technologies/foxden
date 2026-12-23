"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { PasswordInput } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

function Act({ run, label, pending, variant = "secondary", children }: { run: Run; label: string; pending: string; variant?: "primary" | "secondary"; children?: ReactNode }) {
  const router = useRouter();
  return (
    <ActionForm
      action={run}
      onSuccess={(state) => {
        toast(state.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant })} pendingLabel={pending}>
            {label}
          </SubmitButton>
        </FormActions>
      }
    >
      {children ? <div className="growth-stack-tight">{children}</div> : null}
    </ActionForm>
  );
}

/** Write-only, sealed. */
export function ZernioKeyForm({ set, save }: { set: boolean; save: Run }) {
  return (
    <Act run={save} label={set ? "Replace the key" : "Save the key"} pending="Saving…" variant={set ? "secondary" : "primary"}>
      <Field label="Zernio API key" hint={set ? "Kept sealed. Paste a new one to replace it." : "Kept sealed and never shown again."}>
        <PasswordInput name="key" autoComplete="new-password" required />
      </Field>
    </Act>
  );
}

/** Only while the posting service is Zernio. */
export function UseSocialKey({ run }: { run: Run }) {
  return <Act run={run} label="Use the posting service's key" pending="Saving…" />;
}

export function CheckZernioKey({ run }: { run: Run }) {
  return <Act run={run} label="Check" pending="Checking…" />;
}
