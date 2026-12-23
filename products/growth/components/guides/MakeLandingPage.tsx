"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import "./guides.css";

export function MakeLandingPage({ action, primary = false }: { action: (prev: ActionState, form: FormData) => Promise<ActionState>; primary?: boolean }) {
  return (
    <ActionForm action={action} messageAt="start" className="growth-guide-make">
      <SubmitButton className={buttonClass({ variant: primary ? "primary" : "secondary" })} pendingLabel="Making the page…">
        <Icon name="file-plus" /> Make a landing page
      </SubmitButton>
    </ActionForm>
  );
}
