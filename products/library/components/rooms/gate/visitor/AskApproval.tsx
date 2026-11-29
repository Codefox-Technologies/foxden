"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "../../failed";
import { Field, Textarea } from "@/packages/brand/react/controls";
import v from "../../visitor.module.css";
import g from "../gate.module.css";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** Owner approval, as the visitor takes it (lib/rooms/gate/steps/owner-approval.ts): a note if they like, and the ask. */
export function AskApproval({ approver, mail, action }: { approver: string; mail: boolean; action: Action }) {
  const [note, setNote] = useState("");
  return (
    <ActionForm<ActionState> action={action} className={g.form} errorClassName={g.error} onError={toastRefusal(`${approver} was not asked`)}>
      <Field label={`A note for ${approver} (optional)`} hint="Who you are, or why you need the rest of the room.">
        <Textarea name="note" rows={3} maxLength={600} className="fx-input-touch" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
      </Field>
      <button type="submit" className={v.primary}>Ask to be let in</button>
      <p className={g.small}>{approver} is told now.{mail ? " You get an email when they let you in, and this page opens by itself." : " This page opens by itself once they let you in."}</p>
    </ActionForm>
  );
}
