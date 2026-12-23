"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";

/** Nothing here publishes or sends. */
export function UseTranslation({ language, what, use }: { language: string; what: "page" | "post" | "email"; use: (prev: ActionState, form: FormData) => Promise<ActionState> }) {
  return (
    <ActionForm action={use} footer={<SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Using it…">{`Use it as the ${language} ${what}`}</SubmitButton>}>
      <p className="growth-muted">{`It becomes the ${language} translation's draft. Nothing is published or sent until a person does it.`}</p>
    </ActionForm>
  );
}
