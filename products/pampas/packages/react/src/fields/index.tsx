"use client";
import React, { Suspense, type ReactNode } from "react";
import type { Field } from "@codefoxai/pampas-core";
import { usePreviewFieldClick, useStrings } from "../context";
import { TextField } from "./Text";
import { ChoiceField } from "./Choice";
import { ScaleField } from "./Scale";
import { StatementField, SectionField } from "./Misc";
import type { FieldComponents } from "./types";

// Heavier widgets load lazily — each import() is its own chunk, kept out of the entry's
// static closure (budget.test.ts holds the line). The Suspense boundary lives in
// FieldShell below: the single site both layouts render field components through.
const AddressField = React.lazy(() => import("./Address"));
const PictureChoiceField = React.lazy(() => import("./PictureChoice"));
const MatrixField = React.lazy(() => import("./Matrix"));
const RankingField = React.lazy(() => import("./Ranking"));
const SignatureField = React.lazy(() => import("./Signature"));
const UploadField = React.lazy(() => import("./Upload"));

// Field types whose rendered control is a group of inputs (a <fieldset>), not one input
// tied 1:1 to a single id. For these the shell's caption must be a plain <span id="…-label">
// that the fieldset points to via aria-labelledby — a <label htmlFor> would associate with
// only the first radio/checkbox in the group, which both misrepresents the group's name to
// assistive tech and made getByLabelText/getByRole("radio", {name}) ambiguous for anything
// past the first option.
function isGroupField(field: Field): boolean {
  return (field.type === "select" && !field.layout.dropdown) || field.type === "multi_select" || field.type === "yes_no" || field.type === "rating" || field.type === "opinion_scale" || field.type === "picture_choice" || field.type === "matrix" || field.type === "ranking";
}

export function FieldShell({ field, required, error, id, children }: { field: Field; required: boolean; error?: string; id: string; children: ReactNode }) {
  const s = useStrings();
  const onFieldClick = usePreviewFieldClick();
  const isStatic = field.type === "statement" || field.type === "section";
  const isGroup = isGroupField(field);
  const caption = <>{field.label}{required ? <span className="pf-required" aria-hidden="true">{" *"}</span> : <span className="pf-optional"> {s.optional}</span>}</>;
  return (
    <div className={`pf-field pf-field--${field.type}${error ? " pf-field--error" : ""}`} data-field={field.key} data-field-id={onFieldClick ? field.id : undefined} onClickCapture={onFieldClick ? () => onFieldClick(field.id) : undefined}>
      {!isStatic && (isGroup
        ? <span id={`${id}-label`} className="pf-label">{caption}</span>
        : <label className="pf-label" htmlFor={id}>{caption}</label>)}
      {field.hint && !isStatic && <p className="pf-hint" id={`${id}-hint`}>{field.hint}</p>}
      <Suspense fallback={<div className="pf-field-loading" aria-hidden="true" />}>{children}</Suspense>
      {error && <p className="pf-error" id={`${id}-error`} role="alert">{error}</p>}
    </div>
  );
}

export const DEFAULT_COMPONENTS: FieldComponents = {
  short_text: TextField, long_text: TextField, email: TextField, phone: TextField, url: TextField, number: TextField,
  select: ChoiceField, multi_select: ChoiceField, yes_no: ChoiceField,
  rating: ScaleField, opinion_scale: ScaleField, date: ScaleField,
  statement: StatementField, section: SectionField,
  picture_choice: PictureChoiceField, ranking: RankingField, matrix: MatrixField,
  address: AddressField, signature: SignatureField, file_upload: UploadField,
};
