"use client";

import { createContext, useContext, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";
import { checkedValues, choiceChecked, radioStep, radioTarget } from "./choice-state";
import { readingDirection } from "./locale";
import { onFormReset } from "./form-reset";
import { cx } from "./cx";
import { Icon } from "./icons";
import { useField } from "./Form";
import type { ControlSize } from "./vocabulary";

/** Native choices over kit CSS. Groups own a value and reset with their containing form.
 * Use <RadioGroup name="plan" defaultValue="team" options={plans} /> or named Radio children.
 * A label and description make the whole row clickable; native props and refs reach the input.
 * Checkbox requirements belong on individual Checkbox children, never on CheckboxGroup.
 */
interface GroupValue {
  kind: "checkbox" | "radio";
  value: string[] | string;
  name: string;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  invalid?: ComponentProps<"input">["aria-invalid"];
  describedBy?: string;
  size: ControlSize;
  change: (value: string, checked: boolean) => void;
}
const ChoiceContext = createContext<GroupValue | null>(null);

export interface CheckboxProps extends Omit<ComponentProps<"input">, "size" | "type"> {
  /** Visible choice label; falls back to children. */
  label?: ReactNode;
  /** Supporting text below the choice label. */
  description?: ReactNode;
  /** Choice size; inherits its group size or defaults to "default". */
  size?: ControlSize;
  /** Shows the mixed checkbox state without changing checked. */
  indeterminate?: boolean;
  /** Called with the native checked state after a change. */
  onCheckedChange?: (checked: boolean) => void;
  /** Alias callback receiving the native checked state after a change. */
  onValueChange?: (checked: boolean) => void;
}
export type RadioProps = Omit<CheckboxProps, "indeterminate">;
export interface SwitchProps extends RadioProps {
  /** Places the label before or after the switch; defaults to "right". */
  labelPosition?: "left" | "right";
}

function setRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") return ref(value);
  if (ref) ref.current = value;
}

function Choice({ kind, label, description, children, size, indeterminate, onCheckedChange, onValueChange, labelPosition, className, ref, id: suppliedId, name, value = "on", disabled: suppliedDisabled, required: suppliedRequired, readOnly: suppliedReadOnly, checked, defaultChecked, onChange, onClick, onKeyDown, "aria-describedby": describedBy, "aria-invalid": invalid, ...props }: CheckboxProps & { kind: "checkbox" | "radio" | "switch"; labelPosition?: "left" | "right" }) {
  const field = useField();
  const group = useContext(ChoiceContext);
  const grouped = group?.kind === kind;
  const auto = useId();
  const id = suppliedId ?? (grouped ? auto : field.id ?? auto);
  const descriptionId = description != null ? `${id}-description` : undefined;
  const disabled = suppliedDisabled ?? (grouped ? group.disabled : undefined) ?? field.disabled;
  const readOnly = suppliedReadOnly ?? (grouped ? group.readOnly : undefined);
  const required = suppliedRequired ?? (grouped ? group.required : field.required);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const node = input.current;
    if (!node || kind !== "checkbox") return;
    node.indeterminate = !!indeterminate;
    return node.form ? onFormReset(node.form, () => { node.indeterminate = !!indeterminate; }) : undefined;
  }, [indeterminate, kind]);
  const selected = grouped ? choiceChecked(group.value, String(value)) : checked;
  // A native reset (ActionForm resets after every save) puts a checkbox back to its default, and React does not
  // re-apply a controlled `checked` whose value did not change: the box drew off while its state said on, and the next
  // save sent it off. A controlled choice outside a group puts its own value back once the reset has finished.
  const ownControlled = !grouped && checked !== undefined;
  const controlled = useRef(selected);
  controlled.current = selected;
  useEffect(() => {
    const node = input.current;
    if (!node?.form || !ownControlled) return;
    return onFormReset(node.form, () => { node.checked = Boolean(controlled.current); });
  }, [ownControlled]);
  return <label className={cx("fx-choice", labelPosition === "left" && "fx-choice-label-left", className)} htmlFor={id} data-size={size ?? (grouped ? group.size : "default")} data-disabled={disabled || undefined} data-readonly={readOnly || undefined}>
    <input {...props} ref={(node) => { input.current = node; return setRef(ref, node); }} id={id} className={kind === "radio" ? "fx-radio" : kind === "switch" ? "fx-switch" : "fx-checkbox"} type={kind === "radio" ? "radio" : "checkbox"} role={kind === "switch" ? "switch" : undefined} name={grouped ? group.name : name} value={value} checked={selected} defaultChecked={grouped ? undefined : defaultChecked} disabled={disabled} required={required} readOnly={readOnly} aria-readonly={kind !== "radio" && readOnly || undefined} aria-invalid={invalid ?? (grouped ? group.invalid : field.invalid || undefined)} aria-describedby={[describedBy, field.hintId, field.errorId, grouped && group.describedBy, descriptionId].filter(Boolean).join(" ") || undefined}
      onClick={(event) => { onClick?.(event); if (readOnly) event.preventDefault(); }}
      onKeyDown={(event) => { onKeyDown?.(event); if (readOnly && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " "].includes(event.key)) event.preventDefault(); }}
      onChange={(event) => {
        if (readOnly) return;
        onChange?.(event);
        if (event.defaultPrevented) return;
        onCheckedChange?.(event.currentTarget.checked);
        onValueChange?.(event.currentTarget.checked);
        if (grouped) group.change(String(value), event.currentTarget.checked);
      }} />
    {(label != null || children != null || description != null) && <span className="fx-choice-content">
      {(label != null || children != null) && <span className="fx-choice-label">{label ?? children}</span>}
      {description != null && <span id={descriptionId} className="fx-choice-description">{description}</span>}
    </span>}
  </label>;
}

/** Renders a native checkbox with field context, optional description and mixed state. */
export function Checkbox(props: CheckboxProps) { return <Choice {...props} kind="checkbox" />; }
/** Renders a native radio choice, optionally controlled by a RadioGroup. */
export function Radio(props: RadioProps) { return <Choice {...props} kind="radio" />; }
/** Renders a native checkbox with switch semantics and an optional label on either side. */
export function Switch({ labelPosition = "right", ...props }: SwitchProps) { return <Choice {...props} kind="switch" labelPosition={labelPosition} />; }

export interface ChoiceOption {
  /** Submitted option value and stable rendering key. */
  value: string;
  /** Choice label; takes precedence over title and value. */
  label?: ReactNode;
  /** Fallback choice label when label is absent. */
  title?: ReactNode;
  /** Supporting text displayed below the label. */
  description?: ReactNode;
  /** Decorative icon shown when the option is rendered as a radio card. */
  icon?: ReactNode;
  /** Disables this choice even when the group is enabled. */
  disabled?: boolean;
}
interface GroupProps<T> extends Omit<ComponentProps<"fieldset">, "defaultValue"> {
  /** Fieldset legend; takes precedence over label. */
  legend?: ReactNode;
  /** Fallback legend when legend is absent. */
  label?: ReactNode;
  /** Guidance associated with every choice in the group. */
  hint?: ReactNode;
  /** Validation message announced below the group. */
  error?: ReactNode;
  /** Choice data; omit to render explicit Checkbox or Radio children. */
  options?: readonly ChoiceOption[];
  /** Controlled selected value, or array of values for checkboxes. */
  value?: T;
  /** Initial selection; defaults to an empty string or an empty checkbox array. */
  defaultValue?: T;
  /** Called with the next selected value or checkbox value array. */
  onValueChange?: (value: T) => void;
  /** Layout direction for the choices; defaults to "vertical". */
  orientation?: "vertical" | "horizontal";
  /** Control size register; defaults to "default". */
  size?: ControlSize;
  /** Keeps the value visible while preventing changes. */
  readOnly?: boolean;
}
export type CheckboxGroupProps = GroupProps<string[]>;
export type RadioGroupProps = GroupProps<string> & {
  /** Requires a value before the form can be submitted. */
  required?: boolean;
};

function Group<T extends string | string[]>({ kind, cards, legend, label, hint, error, options, value: controlled, defaultValue, onValueChange, orientation = "vertical", size = "default", name: suppliedName, disabled: suppliedDisabled, readOnly, required, children, className, ref, id: suppliedId, onKeyDown, "aria-describedby": describedBy, "aria-labelledby": labelledBy, "aria-invalid": suppliedInvalid, ...props }: GroupProps<T> & { kind: "checkbox" | "radio"; cards?: boolean; required?: boolean }) {
  const field = useField();
  const auto = useId();
  const id = suppliedId ?? field.id ?? auto;
  const name = suppliedName ?? auto;
  const [own, setOwn] = useState<T>(() => defaultValue ?? (kind === "checkbox" ? [] : "") as T);
  const value = controlled ?? own;
  const element = useRef<HTMLFieldSetElement | null>(null);
  const initial = useRef(defaultValue);
  const current = useRef({ controlled, name });
  initial.current = defaultValue;
  current.current = { controlled, name };
  useEffect(() => {
    const form = element.current?.form;
    if (!form) return;
    return onFormReset(form, () => {
      const selected = current.current.controlled;
      if (selected === undefined) {
        setOwn(initial.current ?? (kind === "checkbox" ? [] : "") as T);
      } else {
        // Reset mutates the DOM even if React's controlled state has not changed.
        element.current?.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
          if (input.type === kind && input.name === current.current.name) input.checked = choiceChecked(selected, input.value);
        });
      }
    });
  }, [kind]);
  const disabled = suppliedDisabled ?? field.disabled;
  const hintId = hint != null ? `${id}-group-hint` : undefined;
  const errorId = error ? `${id}-group-error` : undefined;
  const invalid = suppliedInvalid ?? (error || field.invalid ? true : undefined);
  const groupRequired = kind === "radio" ? required ?? field.required : undefined;
  const context: GroupValue = { kind, value, name, disabled, readOnly, required: groupRequired, invalid, describedBy: [hintId, errorId].filter(Boolean).join(" ") || undefined, size, change(option, checked) {
    const next = (Array.isArray(value) ? checkedValues(value, option, checked) : option) as T;
    if (controlled === undefined) setOwn(next);
    onValueChange?.(next);
  } };
  return <ChoiceContext.Provider value={context}>
    <fieldset {...props} id={id} ref={(node) => { element.current = node; return setRef(ref, node); }} className={cx("fx-choice-group", cards && "fx-radio-cards", className)} disabled={disabled} data-orientation={orientation} role={kind === "radio" ? "radiogroup" : undefined} aria-readonly={kind === "radio" && readOnly || undefined} aria-labelledby={labelledBy ?? (legend == null && label == null ? field.labelId : kind === "radio" ? `${id}-legend` : undefined)} aria-invalid={invalid} aria-describedby={[describedBy, field.hintId, field.errorId, hintId, errorId].filter(Boolean).join(" ") || undefined}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (readOnly && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " "].includes(event.key)) event.preventDefault();
        if (kind !== "radio" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const step = radioStep(event.key, readingDirection(event.currentTarget));
        const from = event.target as HTMLInputElement;
        if (!step || from.type !== "radio") return;
        const radios = [...event.currentTarget.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((radio) => radio.name === from.name && !radio.disabled);
        const next = radios[radioTarget(radios.length, radios.indexOf(from), step)];
        if (!next) return;
        event.preventDefault();
        next.focus();
        next.click();
      }}>
      {(legend != null || label != null) && <legend id={`${id}-legend`} className="fx-fieldset-legend">{legend ?? label}{readOnly && <span className="fx-choice-lock"><Icon name="lock" size={14} /></span>}</legend>}
      {hint != null && <p id={hintId} className="fx-form-hint">{hint}</p>}
      <div className="fx-choice-items">{options ? options.map((option) => {
        const Control = kind === "radio" ? Radio : Checkbox;
        return <Control key={option.value} value={option.value} disabled={disabled || option.disabled} description={option.description} className={cards ? "fx-radio-card" : undefined} label={<>{cards && option.icon != null && <span className="fx-radio-card-icon" aria-hidden="true">{option.icon}</span>}{option.label ?? option.title ?? option.value}</>} />;
      }) : children}</div>
      {error && <p id={errorId} className="fx-form-error" role="alert"><Icon name="alert" size={14} />{error}</p>}
    </fieldset>
  </ChoiceContext.Provider>;
}

/** Groups multiple native choices with a shared value array and form-reset behaviour. */
export function CheckboxGroup(props: CheckboxGroupProps) { return <Group {...props} kind="checkbox" />; }
/** Groups native radio choices around one selected value with form-reset behaviour. */
export function RadioGroup(props: RadioGroupProps) { return <Group {...props} kind="radio" />; }
/** Presents a RadioGroup as choice cards with optional icons and descriptions. */
export function RadioCards(props: RadioGroupProps) { return <Group {...props} kind="radio" cards />; }
