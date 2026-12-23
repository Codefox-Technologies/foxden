"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { ChooseForm } from "@/components/settings/ChooseForm";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { Select } from "@/packages/brand/react/controls";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { Face } from "@/packages/brand/react/Marks";
import { PERSON_HUES, type PersonHue } from "@/packages/brand/react/person-hues";
import { setSpaceLookAction, setSpaceTypeAction } from "@/app/(app)/spaces/actions";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { lookProblem, type LookDraft } from "./look-picker";
import { LookFields } from "./LookFields";

/** The hue follows the record the space is linked to unless a manager chooses one. */

const HUE_WORDS: Record<PersonHue, string> = { azure: "Azure", jade: "Jade", rose: "Rose", bronze: "Bronze", green: "Green" };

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
  current: LookDraft;
  typeMark: Mark;
  logoMark: Mark | null;
  typeName: string;
  /** Its stored hue, or null for the default. */
  hue: PersonHue | null;
  defaultHue: PersonHue;
}) {
  const [draft, setDraft] = useState<LookDraft>({ ...current, hasLogo: !!logoMark });
  const [tried, setTried] = useState(false);
  const [chosenHue, setChosenHue] = useState<PersonHue | "">(hue ?? "");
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
      }}
      renderMessage={() => null}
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
      {/* Only a face has a colour to choose: with an icon, an emoji or a logo the choice is kept, and not asked. */}
      {draft.look !== "type" || typeMark.kind !== "initials" ? <input type="hidden" name="hue" value={chosenHue} /> : (
      <fieldset className="lib-hues">
        <legend className="fx-label">Colour of its face</legend>
        <label className="lib-hue-pick">
          <input type="radio" name="hue" value="" checked={chosenHue === ""} onChange={() => setChosenHue("")} />
          <Face name={name} hue={defaultHue} size="row" />
          <span>The default, {HUE_WORDS[defaultHue].toLowerCase()}</span>
        </label>
        {PERSON_HUES.filter((h) => h !== defaultHue || chosenHue === h).map((h) => (
          <label key={h} className="lib-hue-pick">
            <input type="radio" name="hue" value={h} checked={chosenHue === h} onChange={() => setChosenHue(h)} />
            <Face name={name} hue={h} size="row" />
            <span>{HUE_WORDS[h]}</span>
          </label>
        ))}
      </fieldset>
      )}
      <div>
        <SubmitButton className="fx-btn" pendingLabel="Saving…">Save its look</SubmitButton>
      </div>
    </ActionForm>
  );
}
