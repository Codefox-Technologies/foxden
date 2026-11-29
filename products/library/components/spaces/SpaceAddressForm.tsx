"use client";

import { useState } from "react";
import { changeSpaceSlugAction } from "@/app/(app)/spaces/actions";
import { toastRefusal } from "@/components/settings/saved";
import { saysWords, slugify } from "@/lib/spaces/slugify";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";

/**
 * A space's address (`/s/<slug>`), its managers' to change (`changeSpaceSlug`). They choose the words; a few random
 * letters follow them, as on every space's address, so the answer never depends on what other spaces exist and nothing
 * here asks the server whether an address is free. The address it had keeps opening it. Change is offered once the
 * words differ from the ones its address already says.
 */
export function SpaceAddressForm({ spaceId, slug, base, moved }: { spaceId: string; slug: string; /** What stands before the slug, without the scheme ("library.example.com/s/"). */ base: string; /** It has just been changed: say the old one still works. */ moved: boolean }) {
  const [value, setValue] = useState(slug);
  const words = value.trim() ? slugify(value) : "";
  const same = !words || value.trim().toLowerCase() === slug || saysWords(slug, words);
  return (
    <ActionForm action={changeSpaceSlugAction} onError={toastRefusal("Could not change the address.")} className="lib-inline-form">
      <input type="hidden" name="spaceId" value={spaceId} />
      <Field label="Address" hint={same ? `It is ${base}${slug} now. Type the words you want it to say.` : `It will read ${base}${words}, then a few letters, as every space's address ends.`}>
        <Input name="slug" value={value} onChange={(e) => setValue(e.target.value)} required maxLength={60} autoComplete="off" spellCheck={false} autoCapitalize="none" />
      </Field>
      <button type="submit" className="fx-btn" disabled={same}>
        Change address
      </button>
      {moved && (
        <Alert tone="success" size="sm" className="lib-address-moved">
          Its address is {base}{slug} now: your words, then a few letters, as every space's address ends. The old one still opens it.
        </Alert>
      )}
    </ActionForm>
  );
}
