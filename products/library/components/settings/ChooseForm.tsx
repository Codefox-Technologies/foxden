"use client";

import { useRef, type ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastNotice, toastRefusal } from "./saved";

/**
 * A setting that is one of a few choices, saved the moment one is picked (a space's People and settings): no Save
 * beside it, as a switch has none. The action's notice is a toast; a refusal is a toast titled `failed`, and the
 * choice goes back to what is saved. It is a real form, so anything that listens for its submit (a mirrored space's
 * readers guard) still hears it. Its fields are plain radios or selects, read by name as any form's are.
 */
export function ChooseForm({ action, failed, className, children }: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  /** The toast's title when the save is refused or throws ("Could not change who can open it."). */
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
