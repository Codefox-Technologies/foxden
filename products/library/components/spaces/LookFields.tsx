"use client";

import { useId } from "react";
import { Input } from "@/packages/brand/react/controls";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { SPACE_ICON_NAMES } from "@/lib/spaces/icon-names";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { lookProblem, previewMark, type LookChoice, type LookDraft } from "./look-picker";
import { SpaceIconGlyph, SPACE_ICON_WORDS } from "./space-icons";
import { SpaceMark } from "./SpaceMark";

/**
 * The look picker (0043; the owner's ruling 8), shared by a type's editor and a space's Look: the looks on
 * offer as choices, a grid of the house icons, an emoji field, and for a space a logo to upload; beside them a preview
 * of the mark as the sidebar and a list draw it. Its rules are `look-picker.ts`'s, so what it says is wrong is what the
 * server would refuse. The form around it owns the draft and blocks a send while `lookProblem` has something to say.
 */

const CHOICE_WORDS: Record<LookChoice, { label: string; hint: string }> = {
  face: { label: "A face", hint: "Its logo where it has one, else its initials on its colour, square." },
  icon: { label: "An icon", hint: "One of the house icons." },
  emoji: { label: "An emoji", hint: "One emoji, as the system draws it." },
  type: { label: "As its type", hint: "Whatever its type wears." },
  logo: { label: "A logo", hint: "A PNG, JPEG or WebP, on a small white plate." },
};

export function LookFields({
  choices,
  draft,
  onChange,
  preview,
  showProblem,
  typeHint,
}: {
  choices: readonly LookChoice[];
  draft: LookDraft;
  onChange: (next: LookDraft) => void;
  /** What the preview draws without a choice of its own, and the name beside it. */
  preview: { name: string; slug: string; fallback: Mark; logo?: Mark | null };
  /** Say what is wrong (once a send was tried). */
  showProblem: boolean;
  /** "As its type"'s hint, naming the type. */
  typeHint?: string;
}) {
  const id = useId();
  const problem = lookProblem(draft);
  const mark = draft.look === "logo" && preview.logo ? preview.logo : previewMark(draft, preview.fallback);
  return (
    <div className="lib-look">
      <fieldset className="lib-choices">
        <legend className="fx-label">Looks like</legend>
        {choices.map((c) => (
          <label key={c} className="lib-choice">
            <input type="radio" name="look" value={c} checked={draft.look === c} onChange={() => onChange({ ...draft, look: c })} />
            <span className="lib-choice-text">
              <span className="lib-choice-label">{CHOICE_WORDS[c].label}</span>
              <span className="fx-hint">{c === "type" && typeHint ? typeHint : CHOICE_WORDS[c].hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {draft.look === "icon" && (
        <fieldset className="lib-icon-grid">
          <legend className="fx-label">Icon</legend>
          {SPACE_ICON_NAMES.map((name) => (
            <label key={name} className="lib-icon-pick" title={SPACE_ICON_WORDS[name]}>
              <input type="radio" name="icon" value={name} checked={draft.icon === name} onChange={() => onChange({ ...draft, icon: name })} aria-label={SPACE_ICON_WORDS[name]} />
              <SpaceIconGlyph name={name} size={18} />
            </label>
          ))}
        </fieldset>
      )}
      {draft.look === "emoji" && (
        <div className="lib-stack lib-tight">
          <label className="fx-label" htmlFor={`${id}-emoji`}>Emoji</label>
          <Input
            id={`${id}-emoji`}
            name="emoji"
            value={draft.emoji}
            onChange={(e) => onChange({ ...draft, emoji: e.target.value })}
            autoComplete="off"
            className="lib-emoji-field"
            aria-invalid={showProblem && !!problem ? true : undefined}
            aria-describedby={`${id}-problem`}
            placeholder="🏠"
          />
          <span className="fx-hint">Paste one, or open the system&apos;s emoji panel: the Windows key and full stop on Windows, Control, Command and Space on a Mac.</span>
        </div>
      )}
      {draft.look === "logo" && (
        <FileDrop
          name="logo"
          accept="image/png,image/jpeg,image/webp"
          label={preview.logo ? "Drop a new logo here to replace it" : "Drop its logo here"}
          chooseLabel={preview.logo ? "Choose another image" : "Choose an image"}
          onFiles={() => onChange({ ...draft, hasLogo: true })}
        />
      )}
      <p id={`${id}-problem`} className="lib-look-problem" role={showProblem && problem ? "alert" : undefined}>
        {showProblem ? problem : null}
      </p>
      {/* What the choice looks like on the dark sidebar and in a list: a picture of the choices above, so hidden from a screen reader. */}
      <div className="lib-look-preview" aria-hidden>
        <span className="fx-label">Preview</span>
        <span className="lib-look-rail">
          <SpaceMark mark={mark} name={preview.name} slug={preview.slug} size="rail" />
          <span>{preview.name}</span>
        </span>
        <span className="lib-look-row">
          <SpaceMark mark={mark} name={preview.name} slug={preview.slug} size="row" />
          <span>{preview.name}</span>
        </span>
      </div>
    </div>
  );
}
