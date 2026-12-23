"use client";

import { useRef, type ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastNotice, toastRefusal } from "./saved";

/**
 * Saved the moment one is picked; a refusal puts the choice back. It is a real form, so anything that
 * listens for its submit (a mirrored space's readers guard) still hears it.
 */
export function ChooseForm({ action, failed, className, children }: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  failed: string;
  className?: string;
  children: ReactNode;
}) {
  const fields = useRef<HTMLDivElement>(null);
  const refused = toastRefusal(failed);
  return (
    <ActionForm
      action={action}
      className={className}
      submitChord={false}
      renderMessage={() => null}
      onSuccess={toastNotice}
      onError={(state) => {
        refused(state);
        fields.current?.closest("form")?.reset();
      }}
    >
      <div ref={fields} style={{ display: "contents" }} onChange={(e) => (e.target as HTMLInputElement | HTMLSelectElement).form?.requestSubmit()}>
        {children}
      </div>
    </ActionForm>
  );
}
