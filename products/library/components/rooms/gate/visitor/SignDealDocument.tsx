"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "../../failed";
import v from "../../visitor.module.css";
import g from "../gate.module.css";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * The deal's own document, as its signatory takes it (lib/rooms/gate/steps/deal-document.ts): one button,
 * which asks for the signing link and goes straight to it. Nobody else is shown it.
 */
export function SignDealDocument({ label, forEveryone, action }: { label: string; forEveryone: boolean; action: Action }) {
  return (
    <ActionForm<ActionState> action={action} className={g.form} errorClassName={g.error} onError={toastRefusal("The signing page did not open")}>
      <button type="submit" className={v.primary}>Sign the {label}</button>
      <p className={g.small}>
        It opens on the signing page. Once it is signed, the rest of this room opens {forEveryone ? "for everyone invited to it" : "for you"}, at this same link.
      </p>
    </ActionForm>
  );
}
