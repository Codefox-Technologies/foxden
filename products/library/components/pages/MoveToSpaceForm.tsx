"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MouseEvent } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { Field, Select } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { moveToSpaceAction } from "@/app/(app)/p/[id]/move/actions";

/**
 * The move screen's form (§8.1): where to, and one choice about the history (all of it, which is what the form starts
 * on, or the latest version only, which deletes the earlier ones for good and so asks first: a move left
 * on its first choice deleted three versions with no question). Where to is the suite's
 * select (type to filter, the arrows and Enter), grouped by the spaces' types in the sidebar's order, and starts unchosen:
 * a move to another space is never one keystroke away. The screen around it has already shown what
 * moves and what the move revokes; the action re-checks both rights.
 */
export function MoveToSpaceForm({ pageId, title, spaces, earlierVersions }: { pageId: string; title: string; spaces: Array<{ id: string; name: string; group: string; audience: string | null }>; earlierVersions: number }) {
  const confirm = useConfirm();
  const router = useRouter();
  // Into another party's space (a client's), the move asks first and names who can open it there (den gate G6). A move
  // that leaves the earlier versions behind asks too, since they are deleted for good.
  const move = (event: MouseEvent<HTMLButtonElement>) => {
    const button = event.currentTarget;
    const form = new FormData(button.form!);
    const target = spaces.find((s) => s.id === form.get("spaceId"));
    const dropping = earlierVersions > 0 && form.get("withHistory") !== "on";
    if (!target || (!target.audience && !dropping)) return;
    event.preventDefault();
    const versions = earlierVersions === 1 ? "its earlier version" : `its ${earlierVersions} earlier versions`;
    void (async () => {
      if (target.audience && !(await confirm({ title: `Move ${title} into ${target.name}?`, message: target.audience, confirmLabel: "Move", tone: "primary" }))) return;
      if (dropping && !(await confirm({ title: `Delete ${versions} for good?`, message: `Only the latest version of ${title} moves to ${target.name}. The rest cannot be brought back.`, confirmLabel: "Move and delete them", tone: "danger" }))) return;
      button.form!.requestSubmit(button);
    })();
  };
  return (
    <ActionForm
      action={moveToSpaceAction}
      onError={toastRefusal("Could not move it.")}
      // A move that left links behind says so, then opens the page; one that left none has already gone there.
      onSuccess={(state) => {
        if (state.notice) toast(state.notice, { tone: "success", duration: 12_000 });
        if (state.href) router.push(state.href);
      }}
      renderMessage={() => null}
      className="lib-stack"
      messageAt="end"
    >
      <input type="hidden" name="pageId" value={pageId} />
      <Field label="Move it to">
        <Select name="spaceId" required defaultValue="">
          <option value="" disabled>Choose a space</option>
          {[...new Set(spaces.map((s) => s.group))].map((group) => (
            <optgroup key={group} label={group}>
              {spaces.filter((s) => s.group === group).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </optgroup>
          ))}
        </Select>
      </Field>
      {earlierVersions ? (
        <fieldset className="lib-choices">
          <legend className="fx-label">Its history</legend>
          <label className="lib-choice">
            <input type="radio" name="withHistory" value="on" defaultChecked />
            <span className="lib-choice-text">
              <span className="lib-choice-label">Bring its history too</span>
              <span className="fx-hint">{`${earlierVersions === 1 ? "The earlier version moves" : `The ${earlierVersions} earlier versions move`} with it, and everyone who can open the new space can read ${earlierVersions === 1 ? "it" : "them"}.`}</span>
            </span>
          </label>
          <label className="lib-choice">
            <input type="radio" name="withHistory" value="" />
            <span className="lib-choice-text">
              <span className="lib-choice-label">Move the latest version only</span>
              <span className="fx-hint">{`The ${earlierVersions === 1 ? "earlier version is" : `${earlierVersions} earlier versions are`} deleted for good. Choose this when old drafts are not for the people in the new space.`}</span>
            </span>
          </label>
        </fieldset>
      ) : (
        <p className="fx-hint">Nothing here has an earlier version, so there is no history to decide about.</p>
      )}
      <div className="lib-row">
        <button type="submit" className="fx-btn fx-btn-primary" onClick={move}>Move</button>
        <Link className="fx-btn fx-btn-ghost" href={`/p/${pageId}`}>Cancel</Link>
      </div>
    </ActionForm>
  );
}
