"use client";

import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { Field, Input } from "@/packages/brand/react/controls";
import { setSpaceQuotaAction } from "@/app/(app)/actions";

/** A space's own upload quota, for an admin (§15.4): in MB, 0 for none, blank for the install's default. */
export function SpaceQuotaForm({ spaceId, ownMb, defaultWords }: { spaceId: string; ownMb: number | null; defaultWords: string }) {
  return (
    <ActionForm action={setSpaceQuotaAction} onError={toastRefusal("Could not save the quota.")} className="lib-inline-form lib-type-form">
      <input type="hidden" name="spaceId" value={spaceId} />
      <Field label="Its own limit, in MB" hint={`Leave it empty to use this server's usual limit (${defaultWords}). 0 means no limit.`}>
        <Input name="quotaMb" inputMode="numeric" pattern="[0-9]*" defaultValue={ownMb ?? ""} autoComplete="off" />
      </Field>
      <button type="submit" className="fx-btn">Save</button>
    </ActionForm>
  );
}
