"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** `label` names it for a screen reader with what it acts on ("Stop posting A form sign-up here"). */
export function EventButton({ action, label, shown, pending, icon }: { action: Run; label: string; shown: string; pending: string; icon: Parameters<typeof Icon>[0]["name"] }) {
  return (
    <ActionForm
      action={action}
      onSuccess={(state) => toast(state.notice ?? shown, { tone: "success" })}
      onError={(state) => toast(shown, { tone: "danger", description: state.error })}
      renderMessage={() => null}
    >
      <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel={pending} aria-label={label}>
        <Icon name={icon} /> {shown}
      </SubmitButton>
    </ActionForm>
  );
}
