"use client";

import { cloneElement, createContext, isValidElement, useContext, useId, type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { useLocale } from "./locale";
export { Fieldset, FormSection, FormActions, FormGrid } from "./FormLayout";

/** The library's field: with inputs.tsx, the canonical pair (controls.tsx's Field and Input are deprecated).
 * <Field label="Email" hint="For account notices"><Input name="email" /></Field>
 * Controls read useField(), so wrapping adornments do not break names or descriptions,
 * and a Combobox, TagInput or Mentions inside one takes the Field's label instead of its own.
 * Import static layout helpers from FormLayout directly in server components.
 */
export interface FieldContextValue {
  /** Control ID used to associate its label. */
  id?: string;
  /** ID of the field label for aria-labelledby. */
  labelId?: string;
  /** ID of the supporting hint for aria-describedby. */
  hintId?: string;
  /** ID of the validation message for aria-describedby. */
  errorId?: string;
  /** Whether the field currently has a validation error. */
  invalid?: boolean;
  /** Default required state inherited by field controls. */
  required?: boolean;
  /** Default disabled state inherited by field controls. */
  disabled?: boolean;
}
const FieldContext = createContext<FieldContextValue>({});
export const useField = (): FieldContextValue => useContext(FieldContext);

export interface FieldProps extends Omit<ComponentProps<"div">, "children"> {
  /** Visible label associated with the contained control. */
  label: ReactNode;
  /** Supporting guidance displayed above the control. */
  hint?: ReactNode;
  /** Validation message announced below the control and exposed through context. */
  error?: ReactNode;
  /** Marks the contained control as required unless it explicitly overrides the state. */
  required?: boolean;
  /** Displays "Optional" after the label when required is false: drawn only, never part of the control's name. */
  optional?: boolean;
  /** Default disabled state passed to contained controls. */
  disabled?: boolean;
  /** Control and any adornments sharing the field context. */
  children: ReactNode;
}

/** The id belongs to the control. Direct native children also receive the field's attributes. */
export function Field({ label, hint, error, required, optional, disabled, id: suppliedId, className, children, ...props }: FieldProps) {
  const auto = useId();
  const m = useLocale().messages.forms;
  const child = isValidElement<ComponentProps<"input">>(children) ? children : null;
  const id = child?.props.id ?? suppliedId ?? auto;
  const labelId = `${id}-label`;
  const hintId = hint != null ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const value = { id, labelId, hintId, errorId, invalid: !!error, required, disabled };
  const native = child && typeof child.type === "string" && ["input", "select", "textarea"].includes(child.type);
  const content = native ? cloneElement(child, {
    id,
    required: child.props.required ?? required,
    disabled: child.props.disabled ?? disabled,
    "aria-invalid": error ? true : child.props["aria-invalid"],
    "aria-describedby": [child.props["aria-describedby"], hintId, errorId].filter(Boolean).join(" ") || undefined,
  }) : children;
  return (
    <FieldContext.Provider value={value}>
      <div className={cx("fx-form-field", className)} data-disabled={disabled || undefined} {...props}>
        <label id={labelId} className="fx-form-label" htmlFor={id}>
          {label}
          {/* The label names the control, so the mark is hidden from that name: "Team name", never "Team nameOptional". */}
          {optional && !required && <span className="fx-form-optional" aria-hidden="true">{m.optional}</span>}
        </label>
        {hint != null && <p id={hintId} className="fx-form-hint">{hint}</p>}
        {content}
        {error && <p id={errorId} className="fx-form-error" role="alert"><Icon name="alert" size={14} />{error}</p>}
      </div>
    </FieldContext.Provider>
  );
}
