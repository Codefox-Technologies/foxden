"use client";

import { useState } from "react";
import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { ColourPicker } from "@/packages/brand/react/ColourPicker";
import { Input } from "@/packages/brand/react/inputs";
import { assessAccent, InvalidAccentError, normalizeHex } from "@/lib/branding/contrast";
import { saveBrandingAction } from "../actions";
import { formMessage } from "../form-message";
import s from "../settings.module.css";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export interface BrandingFormValues {
  name: string;
  accent: string;
  supportEmail: string;
  footer: string;
  /** App-relative logo URL when one is saved. */
  logoUrl: string | null;
}

/**
 * The one sentence an admin needs about their colour: whether it is used as
 * typed, or which darker cut stands in for it, or why it is refused. Same
 * functions the server runs, so the preview cannot promise what save refuses.
 */
function accentVerdict(raw: string): { tone: "ok" | "note" | "bad"; text: string; fill?: string } | null {
  if (raw.trim() === "") return null;
  if (!normalizeHex(raw)) return { tone: "bad", text: "Enter a hex colour such as #2f6b4f." };
  try {
    const a = assessAccent(raw);
    if (!a.derived) {
      return {
        tone: "ok",
        fill: a.fill,
        text: "Used as entered. White text is easy to read on it.",
      };
    }
    return {
      tone: "note",
      fill: a.fill,
      text: "White text would be hard to read on this colour, so buttons and links will use a darker shade of it instead, shown here.",
    };
  } catch (e) {
    if (e instanceof InvalidAccentError) return { tone: "bad", text: e.message };
    throw e;
  }
}

/** Display name, logo, accent, support address and footer line, saved together. */
export default function BrandingForm({ values }: { values: BrandingFormValues }) {
  const [accent, setAccent] = useState(values.accent);
  const verdict = accentVerdict(accent);
  // A colour save would refuse is the field's error, said as it is typed; the
  // other verdicts are its hint, with the colour buttons will actually take.
  const accentNote = verdict ? (
    <>
      {verdict.text}
      {verdict.fill && <span aria-hidden className={s.swatch} style={{ background: verdict.fill }} />}
    </>
  ) : (
    "Optional. Buttons and links in the emails and on the signing page take this colour. If white text would be hard to read on it, Corsac darkens it to a shade that works; a colour too pale to darken is refused."
  );
  return (
    <ActionForm
      action={guard("Could not save the branding", saveBrandingAction)}
      className={s.fields}
      messageAt="end"
      renderMessage={formMessage}
      footer={
        <FormActions className={s.actions}>
          <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Saving…">
            Save branding
          </SubmitButton>
        </FormActions>
      }
    >
      <Field className={s.field} label="Display name" hint="Shown to signers and in the emails they receive.">
        <Input name="name" maxLength={80} defaultValue={values.name} />
      </Field>

      <Field
        className={s.field}
        label="Logo"
        hint="PNG or JPEG, up to 512 KB and 2000 px a side. SVG is not accepted. Leave empty to keep the current logo."
      >
        <input className="fx-file-native" type="file" name="logo" accept="image/png,image/jpeg" />
      </Field>
      {values.logoUrl && (
        <>
          {/* The saved file, on the page ground it will mostly sit on. */}
          <img className={s.logo} src={withBasePath(values.logoUrl)} alt="Current logo" />
          <Checkbox name="removeLogo" label="Remove the current logo" />
        </>
      )}

      <div className={s.field}>
        <ColourPicker label="Accent colour" name="accent" swatches={[]} native value={accent} onValueChange={setAccent} />
        <p className={verdict?.tone === "bad" ? "fx-form-error" : "fx-hint"} role={verdict?.tone === "bad" ? "alert" : undefined}>
          {verdict?.tone === "bad" ? verdict.text : accentNote}
        </p>
      </div>

      <Field className={s.field} label="Support email" hint="Offered to signers as who to ask if something looks wrong.">
        <Input type="email" name="supportEmail" defaultValue={values.supportEmail} />
      </Field>

      <Field
        className={s.field}
        label="Email footer line"
        hint="One line under the signing and completion emails and the signing pages, such as a company registration. Optional."
      >
        <Input name="footer" maxLength={200} defaultValue={values.footer} />
      </Field>
    </ActionForm>
  );
}
