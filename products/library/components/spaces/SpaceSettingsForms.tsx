"use client";

import { useEffect, useId, useRef, useState } from "react";
import { SPACE_MEMBERSHIP_COPY, SPACE_RIGHT_COPY, SPACE_RIGHTS, VISIBILITY_COPY, VISIBILITY_ORDER, type SpaceRight, type Visibility } from "@codefox/shared/access";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { Field, Input, Select } from "@/packages/brand/react/controls";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";
import { addMemberAction, renameSpaceAction, setGraphColourAction, setMemberRightAction, setVisibilityAction } from "@/app/(app)/actions";
import { ChooseForm } from "@/components/settings/ChooseForm";
import { LegendSwatch } from "@/components/graph/look";
import { SLOT_NAMES } from "@/components/graph/palette";
import { WHO_CAN_OPEN } from "./access-words";

/**
 * A space's settings forms. The rights' and rungs' names are the suite's (`SPACE_RIGHT_COPY`,
 * `VISIBILITY_COPY`); what each rung means for a space is `WHO_CAN_OPEN`. Every action re-checks manage.
 */

function RightOptions() {
  return (
    <>
      {SPACE_RIGHTS.map((r) => (
        <option key={r} value={r}>{SPACE_RIGHT_COPY[r].label}</option>
      ))}
    </>
  );
}

/** What removing a member takes from them, by who can open the space without being in it (canon 10: a confirm names what goes). */
export function removeMemberWords(name: string, spaceName: string, right: SpaceRight, visibility: Visibility): string {
  const kept = "What they wrote here stays.";
  if (visibility === "org") {
    return right === "read"
      ? `${name} can still read ${spaceName}, as everyone in the organisation can. ${kept}`
      : `${name} loses "${SPACE_RIGHT_COPY[right].label}" and can only read ${spaceName}, as everyone in the organisation can. ${kept}`;
  }
  return visibility === "admins"
    ? `${name} will no longer be able to open ${spaceName} or its pages, unless they are a manager. ${kept}`
    : `${name} will no longer be able to open ${spaceName} or its pages. ${kept}`;
}

/**
 * One person's level in a space, and Remove. The only person managing it (`locked`, `isLastHumanManager`) is offered
 * neither, with the reason beside them, since the server refuses both (both were offered, then refused).
 * A refused change puts the menu back on the level they still hold, and is said once, as a toast.
 */
export function MemberRightForm({ spaceId, spaceName, visibility, userId, name, right, locked = false }: { spaceId: string; spaceName: string; visibility: Visibility; userId: string; name: string; right: SpaceRight; locked?: boolean }) {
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
        {/* Choosing is the save (owner: no Save beside every person); the form answers "Saved." in its place. */}
        <Select key={round} name="right" defaultValue={right} aria-label={`What ${name} can do`} aria-describedby={locked ? why : undefined} disabled={locked} search={false} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
          <RightOptions />
        </Select>
      </ActionForm>
      {locked && <span id={why} className="fx-hint">Make someone else a manager first.</span>}
      {/* Set apart from Save and in the danger tone, so the destructive one is never the near neighbour at equal weight (H5). */}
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
          onClick={guardSubmit(confirm, { title: `Remove ${name} from ${spaceName}?`, message: removeMemberWords(name, spaceName, right, visibility), confirmLabel: "Remove from space" })}
        >
          Remove
        </button>
      </ActionForm>
    </div>
  );
}

/** A space's name, its managers' to change (`renameSpace`): the address stays, so nothing linking to it breaks. */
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

/** Adding someone to a space. A refusal is said once, in place above the field (it was said twice, in place and as a toast). */
export function AddMemberForm({ spaceId }: { spaceId: string }) {
  // Held here, not by the form: React resets a form after every action, refused or not, so the reset is turned down
  // and only an add clears the address. A refused one stays in its field to be corrected (G7).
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

/** Who can open the space: its rung on the ladder. Choosing saves (ChooseForm); a mirrored space's guard asks first. */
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
              {/* The ladder's chip (Everyone, Managers, Private), as New space says it: its label's "members" means the
                  whole organisation, which beside "this space's members" read as two things. */}
              <span className="lib-choice-label">{VISIBILITY_COPY[v].chip}</span>
              <span className="fx-hint">{WHO_CAN_OPEN[v]}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </ChooseForm>
  );
}

/** V14: what "AI edits save at once" does, in the words that are true once suggestions and the session revert exist. */
export const AI_WRITES_WORDS =
  "Off: an AI's edit here is a suggestion someone accepts. On: it saves as a version at once, marked as AI, and everything one session wrote can be reverted in one action.";

/** The space's colour in the graph (§7.4): by its type unless a manager names one of the three, or none. */
const COLOUR_CHOICES = [
  { value: "kind", label: "As its type", hint: "The colour its type wears." },
  { value: "1", label: SLOT_NAMES[1]!, slot: 1 },
  { value: "2", label: SLOT_NAMES[2]!, slot: 2 },
  { value: "3", label: SLOT_NAMES[3]!, slot: 3 },
  { value: "0", label: SLOT_NAMES[0]!, hint: "A quiet grey.", slot: 0 },
] as const;

export function GraphColourForm({ spaceId, colour }: { spaceId: string; colour: number | null }) {
  const current = colour === null ? "kind" : String(colour);
  return (
    <ChooseForm action={setGraphColourAction} failed="Could not change its colour.">
      <input type="hidden" name="spaceId" value={spaceId} />
      <fieldset className="lib-choices lib-tick-grid">
        <legend className="fx-sr-only">Its colour in the graph</legend>
        {COLOUR_CHOICES.map((c) => (
          <label key={c.value} className="lib-choice">
            <input type="radio" name="colour" value={c.value} defaultChecked={c.value === current} />
            <span className="lib-choice-text">
              <span className="lib-choice-label lib-colour-choice">
                {"slot" in c && <LegendSwatch slot={c.slot} />}
                {c.label}
              </span>
              {"hint" in c && <span className="fx-hint">{c.hint}</span>}
            </span>
          </label>
        ))}
      </fieldset>
    </ChooseForm>
  );
}
