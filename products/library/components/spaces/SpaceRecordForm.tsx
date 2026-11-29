"use client";

import { useState } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Button } from "@/packages/brand/react/controls";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { Input } from "@/packages/brand/react/inputs";
import { Accordion } from "@/packages/brand/react/Navigation";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { setSpaceRecordAction } from "@/app/(app)/spaces/actions";

/**
 * The record a space stands for (lib/spaces/link.ts), on the space's settings, a manager of Library's: a space made
 * before it was linked (by hand, or by an import) is linked here, so Fennec's events find it and never make a second
 * one. The record is always a name on screen: the one it is linked to as Fennec named it, and the ones Library has
 * heard of with no space yet, picked from a list. Fennec's own reference for a record is typed only under "Link by
 * reference", for a company Fennec has not told Library about yet.
 */
export function SpaceRecordForm({ spaceId, spaceName, what, current, known }: {
  spaceId: string;
  spaceName: string;
  /** The kind of record, as a person says it: "Fennec company". */
  what: string;
  /** What it is linked to now: Fennec's reference, and the name where Library knows it. */
  current: { id: string; name: string | null } | null;
  /** The records Library has heard of that have no space yet. */
  known: ReadonlyArray<{ id: string; name: string }>;
}) {
  const confirm = useConfirm();
  const [changing, setChanging] = useState(false);
  // Said when the action answers, not from the form's own onSuccess: linking and unlinking each take away the form
  // that was submitted (the screen then shows what it is linked to), and a form that is gone reports nothing.
  const act = async (prev: Parameters<typeof toastNotice>[0], form: FormData) => {
    const state = await setSpaceRecordAction(prev, form);
    if (!state.error) {
      toastNotice(state);
      setChanging(false);
    }
    return state;
  };
  const picking = !current || changing;
  return (
    <div className="lib-stack lib-setting-body">
      {current && (
        <SettingsRow
          label={what}
          hint={current.name ? "What Fennec sends about this company lands in this space, and the space takes the company's name." : "Fennec has not told Vulpes this company's name yet. It will show here once it does."}
        >
          <strong>{current.name ?? "Linked"}</strong>
          {!changing && <Button size="sm" onClick={() => setChanging(true)}>Change</Button>}
          <ActionForm action={act} onError={toastRefusal("Could not unlink it.")} renderMessage={() => null}>
            <input type="hidden" name="spaceId" value={spaceId} />
            <input type="hidden" name="record" value="" />
            <button
              type="submit"
              className="fx-btn fx-btn-sm fx-btn-ghost"
              onClick={guardSubmit(confirm, {
                title: current.name && current.name !== spaceName ? `Unlink ${spaceName} from ${current.name}?` : `Unlink ${spaceName} from its ${what}?`,
                message: `The space and everything in it stay. What Fennec sends about ${current.name ?? "the company"} stops landing here, and Fennec may make a new space for it.`,
                confirmLabel: "Unlink",
              })}
            >
              Unlink
            </button>
          </ActionForm>
        </SettingsRow>
      )}
      {picking &&
        (known.length ? (
          <ActionForm action={act} onError={toastRefusal("Could not link it.")} renderMessage={() => null} className="lib-inline-form">
            <input type="hidden" name="spaceId" value={spaceId} />
            <Field label={current ? `Link it to another ${what}` : `Link it to a ${what}`} hint={`The ones with no space yet. One space for each ${what}.`}>
              <Combobox name="record" options={known.map((k) => ({ value: k.id, label: k.name }))} emptyText="No company by that name is waiting for a space." />
            </Field>
            <button type="submit" className="fx-btn">Link</button>
            {changing && <Button variant="ghost" onClick={() => setChanging(false)}>Cancel</Button>}
          </ActionForm>
        ) : (
          <p className="fx-hint">
            {current ? "Every other company Fennec has told Vulpes about has a space already." : `Not linked to a ${what}. Every company Fennec has told Vulpes about has a space already; a new one appears here when Fennec sends it.`}
            {changing && <> <button type="button" className="fx-link" onClick={() => setChanging(false)}>Cancel</button></>}
          </p>
        ))}
      {picking && (
        <Accordion
          items={[
            {
              value: "reference",
              title: "Link by reference",
              content: (
                <ActionForm action={act} onError={toastRefusal("Could not link it.")} renderMessage={() => null} className="lib-inline-form">
                  <input type="hidden" name="spaceId" value={spaceId} />
                  <Field label="Fennec's reference" hint={`For a ${what} Fennec has not told Vulpes about yet. It is the last part of the company's address in Fennec.`}>
                    <Input name="record" defaultValue={current?.id ?? ""} required maxLength={200} autoComplete="off" spellCheck={false} />
                  </Field>
                  <button type="submit" className="fx-btn">Link</button>
                </ActionForm>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}
