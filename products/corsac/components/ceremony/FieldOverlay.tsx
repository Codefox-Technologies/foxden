"use client";

import type { CSSProperties } from "react";
import { useEffect, useState } from "react";
import type { PageViewport } from "@/components/pdf/PdfPages";
import { Icon } from "@/packages/brand/react/icons";
import type { CeremonyField } from "./api";
import styles from "./ceremony.module.css";

/**
 * One absolutely-positioned field box over a PDF page, at
 * `fraction × viewport` coordinates. Own fields are interactive; other
 * signers' inserted values render read-only.
 */
interface Props {
  field: CeremonyField;
  vp: PageViewport;
  own: boolean;
  /** Consent + OTP satisfied — own fields accept input. */
  interactive: boolean;
  /** The guided walk's current target — gets the highlight ring. */
  isNext: boolean;
  /** Data-URL of this signer's adopted PNG, for rendering inserted signatures. */
  signaturePreview: string | null;
  onActivate(field: CeremonyField): void;
  onClear(field: CeremonyField): void;
  onCommitText(field: CeremonyField, value: string): void;
  /** Reopen the adoption modal on an already-signed field — draw or type a
   *  different mark instead of the auto-reused master. Signature/initials
   *  only; every other field type is edited by clearing and retyping. */
  onEdit(field: CeremonyField): void;
}

const TYPE_LABEL: Record<string, string> = {
  signature: "Sign",
  initials: "Initials",
  date: "Date",
  name: "Name",
  email: "Email",
  text: "Text",
  checkbox: "",
  dropdown: "Choose",
  radio: "Choose",
};

export default function FieldOverlay({
  field,
  vp,
  own,
  interactive,
  isNext,
  signaturePreview,
  onActivate,
  onClear,
  onCommitText,
  onEdit,
}: Props) {
  const heightPx = Math.round(field.h * vp.height);
  const style: CSSProperties = {
    left: Math.round(field.x * vp.width),
    top: Math.round(field.y * vp.height),
    width: Math.round(field.w * vp.width),
    height: heightPx,
    fontSize: Math.max(10, Math.min(Math.round(heightPx * 0.5), 15)),
  };
  const inserted = !!field.insertedAt;

  if (!own) {
    // Only others' INSERTED fields reach the client (lib/ceremony/state).
    return (
      <div className={styles.fieldOther} style={style} data-field-id={field.id}>
        <span className={styles.fieldLabel}>{displayValue(field)}</span>
      </div>
    );
  }

  const classes = [
    styles.fieldOwn,
    field.required ? "" : styles.fieldOptional,
    isNext ? styles.fieldNext : "",
    inserted ? styles.fieldFilled : "",
  ]
    .filter(Boolean)
    .join(" ");

  // The shell owns the geometry and never clips, so the clear button's
  // −12px offset (and its 44px invisible tap target) stays hittable; the
  // inner box carries the field look and clips its own content.
  if (field.type === "text" && !field.readOnly) {
    return (
      <div className={styles.fieldShell} style={style} data-field-id={field.id}>
        <div className={classes}>
          <TextBox field={field} disabled={!interactive} onCommit={onCommitText} />
        </div>
        {inserted && interactive && <ClearButton field={field} onClear={onClear} />}
      </div>
    );
  }

  if ((field.type === "dropdown" || field.type === "radio") && !field.readOnly) {
    const radio = field.type === "radio";
    return (
      <div className={styles.fieldShell} style={style} data-field-id={field.id}>
        <div
          className={`${classes} ${radio ? styles.fieldRadioBox : ""}`}
          style={radio ? { height: "auto", minHeight: "100%", overflow: "visible" } : undefined}
        >
          {radio ? (
            <RadioBox field={field} disabled={!interactive} onCommit={onCommitText} />
          ) : (
            <SelectBox field={field} disabled={!interactive} onCommit={onCommitText} />
          )}
        </div>
        {inserted && interactive && <ClearButton field={field} onClear={onClear} />}
      </div>
    );
  }

  // A date field auto-fills with today on the first click — a fast, usually
  // correct default — but once filled it becomes an ordinary editable date
  // input rather than a disabled button, so "today" is a starting point the
  // signer can change, never the only date they're allowed to sign with.
  if (field.type === "date" && !field.readOnly && inserted) {
    return (
      <div className={styles.fieldShell} style={style} data-field-id={field.id}>
        <div className={classes}>
          <DateBox field={field} disabled={!interactive} onCommit={onCommitText} />
        </div>
        {interactive && <ClearButton field={field} onClear={onClear} />}
      </div>
    );
  }

  return (
    <div className={styles.fieldShell} style={style} data-field-id={field.id}>
      <div className={classes} style={{ padding: 0 }}>
        <button
          type="button"
          disabled={!interactive || field.readOnly || (inserted && field.type !== "checkbox")}
          onClick={() => onActivate(field)}
          className={styles.fieldButton}
          style={{
            justifyContent: field.type === "checkbox" ? "center" : "flex-start",
            cursor: interactive && !field.readOnly ? "pointer" : "default",
          }}
          aria-label={field.label ?? `${field.type} field`}
        >
          <FieldContent field={field} signaturePreview={signaturePreview} />
        </button>
      </div>
      {inserted && interactive && !field.readOnly && field.type !== "checkbox" && (
        <>
          {(field.type === "signature" || field.type === "initials") && (
            <EditButton field={field} onEdit={onEdit} />
          )}
          <ClearButton field={field} onClear={onClear} />
        </>
      )}
    </div>
  );
}

function FieldContent({
  field,
  signaturePreview,
}: {
  field: CeremonyField;
  signaturePreview: string | null;
}) {
  const inserted = !!field.insertedAt;
  if (field.type === "checkbox") {
    return <span aria-hidden>{inserted ? "☑" : "☐"}</span>;
  }
  if (field.type === "signature" || field.type === "initials") {
    if (!inserted) {
      return <span className={styles.fieldLabel}>{field.label ?? TYPE_LABEL[field.type]}</span>;
    }
    return signaturePreview ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img className={styles.fieldImg} src={signaturePreview} alt="Your signature" />
    ) : (
      <span className={styles.fieldLabel}>Signed</span>
    );
  }
  return (
    <span className={styles.fieldLabel}>
      {inserted || field.readOnly
        ? (field.value ?? "")
        : (field.label ?? TYPE_LABEL[field.type] ?? field.type)}
    </span>
  );
}

function TextBox({
  field,
  disabled,
  onCommit,
}: {
  field: CeremonyField;
  disabled: boolean;
  onCommit(field: CeremonyField, value: string): void;
}) {
  const [text, setText] = useState(field.value ?? "");
  useEffect(() => {
    setText(field.value ?? "");
  }, [field.value]);
  return (
    <input
      className={styles.fieldInput}
      value={text}
      disabled={disabled}
      placeholder={field.label ?? "Text"}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text !== (field.value ?? "")) onCommit(field, text.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      aria-label={field.label ?? "Text field"}
    />
  );
}

/**
 * Dropdown: a native select, so the keyboard, the screen reader and the
 * touch picker are the platform's. A pick commits at once (like a date); the
 * empty choice clears. The server re-checks the value against the options.
 */
function SelectBox({
  field,
  disabled,
  onCommit,
}: {
  field: CeremonyField;
  disabled: boolean;
  onCommit(field: CeremonyField, value: string): void;
}) {
  return (
    <select
      className={styles.fieldInput}
      value={field.value ?? ""}
      disabled={disabled}
      onChange={(e) => onCommit(field, e.target.value)}
      aria-label={field.label ?? "Choose one"}
    >
      <option value="">{field.label ?? "Choose one"}</option>
      {(field.options ?? []).map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
}

/** Radio group: real radio inputs in a labelled fieldset, arrow keys native. */
function RadioBox({
  field,
  disabled,
  onCommit,
}: {
  field: CeremonyField;
  disabled: boolean;
  onCommit(field: CeremonyField, value: string): void;
}) {
  return (
    <fieldset className={styles.fieldRadioGroup} disabled={disabled}>
      <legend className={styles.fieldRadioLegend}>{field.label ?? "Choose one"}</legend>
      {(field.options ?? []).map((o) => (
        <label key={o} className={styles.fieldRadioOption}>
          <input
            type="radio"
            name={`field-${field.id}`}
            value={o}
            checked={field.value === o}
            onChange={() => onCommit(field, o)}
          />
          {o}
        </label>
      ))}
    </fieldset>
  );
}

/** yyyy-mm-dd, the shape both `<input type="date">` and insertField want. */
function DateBox({
  field,
  disabled,
  onCommit,
}: {
  field: CeremonyField;
  disabled: boolean;
  onCommit(field: CeremonyField, value: string): void;
}) {
  const [date, setDate] = useState(field.value ?? "");
  useEffect(() => {
    setDate(field.value ?? "");
  }, [field.value]);
  return (
    <input
      type="date"
      className={styles.fieldInput}
      value={date}
      disabled={disabled}
      // A date picker's change event IS "I chose one" — unlike free text
      // there is no partial/mid-edit state worth waiting for a blur to
      // avoid, and waiting would leave a picked date uncommitted if the
      // signer moves on by clicking straight into the next field.
      onChange={(e) => {
        setDate(e.target.value);
        if (e.target.value) onCommit(field, e.target.value);
      }}
      aria-label={field.label ?? "Date field"}
    />
  );
}

function ClearButton({
  field,
  onClear,
}: {
  field: CeremonyField;
  onClear(field: CeremonyField): void;
}) {
  return (
    <button
      type="button"
      className={styles.fieldClear}
      onClick={() => onClear(field)}
      aria-label="Clear this field"
    >
      <Icon name="x" size={12} />
    </button>
  );
}

function EditButton({
  field,
  onEdit,
}: {
  field: CeremonyField;
  onEdit(field: CeremonyField): void;
}) {
  return (
    <button
      type="button"
      className={styles.fieldEdit}
      onClick={() => onEdit(field)}
      aria-label={`Change your ${field.type === "initials" ? "initials" : "signature"}`}
    >
      <Icon name="pencil" size={12} />
    </button>
  );
}

function displayValue(field: CeremonyField): string {
  if (field.type === "checkbox") return "☑";
  if (field.type === "signature" || field.type === "initials") return "Signed";
  return field.value ?? "";
}
