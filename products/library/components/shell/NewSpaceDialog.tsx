"use client";

import { useState } from "react";
import { VISIBILITY_COPY, VISIBILITY_ORDER, type Visibility } from "@codefox/shared/access";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox, RadioGroup } from "@/packages/brand/react/Choice";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field, Input } from "@/packages/brand/react/controls";
import { createSpaceAction } from "@/app/(app)/actions";
import { PlusIcon } from "@/components/icons";
import { WHO_CAN_OPEN } from "@/components/spaces/access-words";
import { WHAT_A_SPACE_IS } from "@/components/spaces/type-words";
import { slugify } from "@/lib/spaces/slugify";

export interface NewSpaceType {
  key: string;
  singular: string;
  plural: string;
  defaultVisibility: Visibility;
  /** The record its spaces stand for ("a Fennec company"), in words, or null. */
  linkWords: string | null;
}

/**
 * The maker becomes its first manager. A type is asked for only where there is more than one, and the
 * sharing rung starts where the type says. `mayMirror` offers git (More options) to the people who manage
 * Library.
 */
export function NewSpaceDialog({ types, compact = false, mayMirror = false, defaultType, primary = false, defaultOpen = false }: { types: readonly NewSpaceType[]; compact?: boolean; mayMirror?: boolean; defaultType?: string; primary?: boolean; defaultOpen?: boolean }) {
  const first = types.find((t) => t.key === defaultType) ?? types[0];
  const [key, setKey] = useState(first?.key ?? "");
  const [rung, setRung] = useState<Visibility>(first?.defaultVisibility ?? "private");
  const [mirrored, setMirrored] = useState(false);
  const [name, setName] = useState("");
  const type = types.find((t) => t.key === key);
  const more = mayMirror || !!type?.linkWords;
  return (
    <Dialog defaultOpen={defaultOpen}>
      <DialogTrigger className={compact ? "fx-btn fx-btn-ghost fx-btn-xs" : primary ? "fx-btn fx-btn-primary" : "fx-btn"} aria-label="New space" title={compact ? "New space" : undefined}>
        <PlusIcon />
        {!compact && <span>New space</span>}
      </DialogTrigger>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>New space</DialogTitle>
        <DialogDescription>{WHAT_A_SPACE_IS}</DialogDescription>
        {types.length ? (
          <ActionForm action={createSpaceAction} className="lib-stack lib-dialog-form">
            {/* The words its address will say, as they are typed. Worked out here from the name alone: nothing asks the server what exists. */}
            <Field label="Name" hint={name.trim() ? `Its address will start /s/${slugify(name)}, with a few letters after it. You can change either later.` : "What people will look for it by. You can change it later."}>
              <Input name="name" required maxLength={80} autoComplete="off" placeholder="Marketing, Hiring, Project Atlas" data-autofocus="" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            {types.length > 1 ? (
              <RadioGroup
                legend="Kind of space"
                name="type"
                orientation={types.length > 4 ? "vertical" : "horizontal"}
                value={key}
                onValueChange={(next) => {
                  setKey(next);
                  const t = types.find((x) => x.key === next);
                  if (t) setRung(t.defaultVisibility);
                }}
                options={types.map((t) => ({ value: t.key, label: t.singular }))}
              />
            ) : (
              <input type="hidden" name="type" value={key} />
            )}
            <RadioGroup
              legend="Who can open it"
              name="visibility"
              value={rung}
              onValueChange={(v) => setRung(v as Visibility)}
              // The ladder's chip words, since its labels speak of "members" for the whole organisation, beside a
              // space's own members.
              options={VISIBILITY_ORDER.map((v) => ({ value: v, label: VISIBILITY_COPY[v].chip, description: WHO_CAN_OPEN[v] }))}
            />
            <p className="fx-hint">You will manage it. Add people once it is made, from its More menu, People and settings.</p>
            {more && (
              <details className="lib-more-options">
                <summary>More options</summary>
                <div className="lib-stack">
                  {type?.linkWords && !mirrored && (
                    <Field label={`Its ${type.linkWords} (optional)`} hint={`The record's id, when this space is for one that already exists. One space in ${type.plural} for each.`}>
                      <Input name="linkedRecordId" autoComplete="off" />
                    </Field>
                  )}
                  {mayMirror && <Checkbox name="mirrored" value="1" checked={mirrored} onChange={(e) => setMirrored(e.target.checked)} label="Its pages come from git" description="For docs kept in a repository: read only here, and you say what it follows in its settings." />}
                </div>
              </details>
            )}
            <DialogFooter>
              <DialogClose type="button" className="fx-btn fx-btn-ghost">Cancel</DialogClose>
              <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Creating…">Create space</SubmitButton>
            </DialogFooter>
          </ActionForm>
        ) : (
          <p className="lib-note">This organisation has no space types yet. A manager adds one in Settings, Space types.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
