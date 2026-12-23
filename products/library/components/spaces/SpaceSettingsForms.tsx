"use client";

import { useEffect, useId, useRef, useState } from "react";
import { SPACE_MEMBERSHIP_COPY, SPACE_RIGHT_COPY, SPACE_RIGHTS, VISIBILITY_COPY, VISIBILITY_ORDER, type SpaceRight, type Visibility } from "@codefox/shared/access";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { Field, Input, Select } from "@/packages/brand/react/controls";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";
import { addMemberAction, renameSpaceAction, setMemberRightAction, setVisibilityAction } from "@/app/(app)/actions";
import { ChooseForm } from "@/components/settings/ChooseForm";
import { WHO_CAN_OPEN } from "./access-words";

/** Every action re-checks manage. What each rung means for a space is `WHO_CAN_OPEN`. */

function RightOptions({ from = "read" }: { from?: SpaceRight }) {
  return (
    <>
      {SPACE_RIGHTS.slice(SPACE_RIGHTS.indexOf(from)).map((r) => (
        <option key={r} value={r}>{SPACE_RIGHT_COPY[r].label}</option>
      ))}
    </>
  );
}

function removeMemberWords(name: string, spaceName: string, right: SpaceRight, visibility: Visibility, ownersEdit: boolean): string {
  const kept = "What they wrote here stays.";
  if (visibility === "org") {
    if (ownersEdit) return `${name} loses "${SPACE_RIGHT_COPY[right].label}" and can only read ${spaceName}, unless they own this client or a deal with it in Customers: then they can edit it. ${kept}`;
    return right === "read"
      ? `${name} can still read ${spaceName}, as everyone in the organisation can. ${kept}`
      : `${name} loses "${SPACE_RIGHT_COPY[right].label}" and can only read ${spaceName}, as everyone in the organisation can. ${kept}`;
  }
  return visibility === "admins"
    ? `${name} will no longer be able to open ${spaceName} or its pages, unless they are a manager. ${kept}`
    : `${name} will no longer be able to open ${spaceName} or its pages. ${kept}`;
}

/**
 * The only person managing it (`locked`, `isLastHumanManager`) is offered neither a change nor Remove,
 * since the server refuses both. Somebody who edits because they own the client or a deal in Fennec
 * (`follows`) can be given more here, never less: that is changed in Fennec.
 */
export function MemberRightForm({ spaceId, spaceName, visibility, userId, name, right, locked = false, follows = false, ownersEdit = false }: { spaceId: string; spaceName: string; visibility: Visibility; userId: string; name: string; right: SpaceRight; locked?: boolean; follows?: boolean; ownersEdit?: boolean }) {
  const confirm = useConfirm();
  const why = useId();
  // Drawn again on a refusal, so the menu shows the level they still hold rather than the one refused.
  const [round, setRound] = useState(0);
  const refused = toastRefusal(`Could not change what ${name} can do.`);
  return (
    <div className="lib-member-controls">
      <ActionForm action={setMemberRightAction} onError={(state) => { setRound((n) => n + 1); refused(state); }} renderMessage={() => null} className="lib-member-controls">
        <input type="hidden" name="spaceId" value={spaceId} />
        <input type="hidden" name="userId" value={userId} />
        <Select key={round} name="right" defaultValue={right} aria-label={`What ${name} can do`} aria-describedby={locked || follows ? why : undefined} disabled={locked} search={false} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
          <RightOptions from={follows ? right : undefined} />
        </Select>
      </ActionForm>
      {locked && <span id={why} className="fx-hint">Make someone else a manager first.</span>}
      {follows && <span id={why} className="fx-hint">Owns this client or a deal in Customers</span>}
      {!follows && (
        <ActionForm action={setMemberRightAction} onError={toastRefusal(`Could not remove ${name}.`)} renderMessage={() => null} className="lib-member-remove">
          <input type="hidden" name="spaceId" value={spaceId} />
          <input type="hidden" name="userId" value={userId} />
          <input type="hidden" name="right" value="remove" />
          <button
            type="submit"
            className="fx-btn fx-btn-sm fx-btn-danger"
            aria-label={`Remove ${name} from ${spaceName}`}
            aria-describedby={locked ? why : undefined}
            disabled={locked}
            title={locked ? SPACE_MEMBERSHIP_COPY.lastHumanManager : undefined}
            onClick={guardSubmit(confirm, { title: `Remove ${name} from ${spaceName}?`, message: removeMemberWords(name, spaceName, right, visibility, ownersEdit), confirmLabel: "Remove from space" })}
          >
            Remove
          </button>
        </ActionForm>
      )}
    </div>
  );
}

export function SpaceNameForm({ spaceId, name, hint }: { spaceId: string; name: string; hint: string }) {
  return (
    <ActionForm action={renameSpaceAction} className="lib-inline-form">
      <input type="hidden" name="spaceId" value={spaceId} />
      <Field label="Name" hint={hint}>
        <Input name="name" defaultValue={name} required maxLength={80} autoComplete="off" />
      </Field>
      <button type="submit" className="fx-btn">Rename</button>
    </ActionForm>
  );
}

/** A refusal is said once, in place above the field. */
export function AddMemberForm({ spaceId }: { spaceId: string }) {
  // Held here, not by the form: React resets a form after every action, refused or not, so the reset is turned down
  // and only an add clears the address. A refused one stays in its field to be corrected.
  const [email, setEmail] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const form = field.current?.form;
    const keep = (e: Event) => e.preventDefault();
    form?.addEventListener("reset", keep);
    return () => form?.removeEventListener("reset", keep);
  }, []);
  return (
    <ActionForm action={addMemberAction} className="lib-add-member" onSuccess={() => setEmail("")}>
      <input type="hidden" name="spaceId" value={spaceId} />
      <Input ref={field} name="email" type="email" required placeholder="Email address" aria-label="Their email address" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Select name="right" defaultValue="read" aria-label="What they can do" search={false}>
        <RightOptions />
      </Select>
      <button type="submit" className="fx-btn fx-btn-primary">Add to space</button>
    </ActionForm>
  );
}

export function VisibilityForm({ spaceId, visibility }: { spaceId: string; visibility: Visibility }) {
  return (
    <ChooseForm action={setVisibilityAction} failed="Could not change who can open it.">
      <input type="hidden" name="spaceId" value={spaceId} />
      <fieldset className="lib-choices">
        <legend className="fx-sr-only">Who can open it</legend>
        {VISIBILITY_ORDER.map((v) => (
          <label key={v} className="lib-choice">
            <input type="radio" name="visibility" value={v} defaultChecked={v === visibility} />
            <span className="lib-choice-text">
              <span className="lib-choice-label">{VISIBILITY_COPY[v].chip}</span>
              <span className="fx-hint">{WHO_CAN_OPEN[v]}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </ChooseForm>
  );
}

export const AI_WRITES_WORDS =
  "Off: an AI's edit here is a suggestion someone accepts. On: it saves as a version at once, marked as AI, and everything one session wrote can be reverted in one action.";
