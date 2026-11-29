"use client";

import { useState } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { ChooseForm } from "@/components/settings/ChooseForm";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { refusalOnly, SaveBar, useUnsaved } from "@/components/settings/SaveBar";
import { Select } from "@/packages/brand/react/controls";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { Face } from "@/packages/brand/react/Marks";
import { PERSON_HUES, type PersonHue } from "@/packages/brand/react/person-hues";
import { setSpaceLookAction, setSpaceTypeAction } from "@/app/(app)/spaces/actions";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { lookProblem, type LookDraft } from "./look-picker";
import { LookFields } from "./LookFields";

/**
 * A space's Type and Look (0043). Type is an admin's: the organisation's types, the space's own chosen. Look is its
 * managers': as its type, one of the house icons, one emoji or an uploaded logo, and the hue its face wears, which
 * follows the record it is linked to unless a manager chooses one.
 */

const HUE_WORDS: Record<PersonHue, string> = { azure: "Azure", jade: "Jade", rose: "Rose", bronze: "Bronze", green: "Green" };

/** The kind of space it is, picked from the organisation's types. Choosing saves (ChooseForm). */
export function SpaceTypeForm({ spaceId, current, types }: { spaceId: string; current: string; types: ReadonlyArray<{ key: string; plural: string; singular: string }> }) {
  return (
    <ChooseForm action={setSpaceTypeAction} failed="Could not change its kind.">
      <input type="hidden" name="spaceId" value={spaceId} />
      <SettingsRow
        label="Kind"
        hint="Where it sits in the sidebar, what it is called and what it may do."
        control={
          <Select id="space-type-pick" name="type" defaultValue={current} search={false}>
            {types.map((t) => (
              <option key={t.key} value={t.key}>{t.singular}</option>
            ))}
          </Select>
        }
      />
    </ChooseForm>
  );
}

export function SpaceLookForm({
  spaceId,
  name,
  slug,
  current,
  typeMark,
  logoMark,
  typeName,
  hue,
  defaultHue,
}: {
  spaceId: string;
  name: string;
  slug: string;
  /** Its own look now: as its type, an icon, an emoji or its uploaded logo. */
  current: LookDraft;
  /** What it draws with no look of its own (its type's look, or its face). */
  typeMark: Mark;
  /** Its uploaded logo's mark, while it has one. */
  logoMark: Mark | null;
  typeName: string;
  /** Its stored hue, or null for the default. */
  hue: PersonHue | null;
  /** The hue it takes when none is chosen. */
  defaultHue: PersonHue;
}) {
  const first: LookDraft = { ...current, hasLogo: !!logoMark };
  const [draft, setDraft] = useState<LookDraft>(first);
  const [tried, setTried] = useState(false);
  const [chosenHue, setChosenHue] = useState<PersonHue | "">(hue ?? "");
  const unsaved = useUnsaved(`${draft.look}:${draft.icon}:${draft.emoji}:${draft.hasLogo}:${chosenHue}`);
  const faceHue = chosenHue || defaultHue;
  const fallback: Mark = typeMark.kind === "initials" ? { ...typeMark, hue: faceHue } : typeMark;
  return (
    <ActionForm
      action={setSpaceLookAction} onError={toastRefusal("Could not save its look.")}
      className="lib-stack lib-setting-body"
      onSubmit={(e) => {
        setTried(true);
        if (lookProblem(draft)) e.preventDefault();
      }}
      onSuccess={(state) => {
        setTried(false);
        toastNotice(state);
        unsaved.saved();
      }}
      // A long form: nothing to press until something changes, then Save stays in reach (components/settings/SaveBar.tsx).
      messageAt="end"
      renderMessage={refusalOnly}
    >
      <input type="hidden" name="spaceId" value={spaceId} />
      <input type="hidden" name="hasLogo" value={logoMark ? "1" : ""} />
      <LookFields
        choices={["type", "icon", "emoji", "logo"]}
        draft={draft}
        onChange={setDraft}
        preview={{ name, slug, fallback, logo: logoMark }}
        showProblem={tried}
        typeHint={`Whatever ${typeName} wears.`}
      />
      <fieldset className="lib-hues">
        <legend className="fx-label">Colour of its face</legend>
        <label className="lib-hue-pick">
          <input type="radio" name="hue" value="" checked={chosenHue === ""} onChange={() => setChosenHue("")} />
          <Face name={name} hue={defaultHue} size="row" />
          <span>The default, {HUE_WORDS[defaultHue].toLowerCase()}</span>
        </label>
        {/* The default's own hue is the first option already, unless the space chose it. */}
        {PERSON_HUES.filter((h) => h !== defaultHue || chosenHue === h).map((h) => (
          <label key={h} className="lib-hue-pick">
            <input type="radio" name="hue" value={h} checked={chosenHue === h} onChange={() => setChosenHue(h)} />
            <Face name={name} hue={h} size="row" />
            <span>{HUE_WORDS[h]}</span>
          </label>
        ))}
      </fieldset>
      <SaveBar unsaved={unsaved} onDiscard={() => (setDraft(first), setChosenHue(hue ?? ""), setTried(false))} />
    </ActionForm>
  );
}
