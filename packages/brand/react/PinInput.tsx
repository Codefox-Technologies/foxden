"use client";

import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { useField } from "./Form";
import { onFormReset } from "./form-reset";
import { readingDirection, useLocale } from "./locale";
import { pinSlots, pinCode, pinComplete, pinInput, pinKey, pinInputText, type PinChange } from "./pin-state";
import type { ControlSize } from "./vocabulary";

export interface PinInputProps extends Omit<ComponentProps<"div">, "defaultValue" | "onChange" | "onComplete"> {
  /** Accessible name of the digit group when no Field label is supplied. */
  label?: string;
  /** Number of digit boxes, an integer from 1 to 32. */
  length?: number;
  /** Controlled code containing digits only; leading zeroes are preserved. */
  value?: string;
  /** Initial code for an uncontrolled input. */
  defaultValue?: string;
  /** Called when digits change, including an incomplete code. */
  onValueChange?: (value: string) => void;
  /** Called when an edit fills every digit; does not submit the form. */
  onComplete?: (value: string) => void;
  /** Name of the single hidden input submitting the entire code. */
  name?: string;
  /** ID of the form receiving the code when rendered outside it. */
  form?: string;
  /** Height and width register for the digit boxes. */
  size?: ControlSize;
  /** Disables all boxes and form submission; inherits Field state, otherwise false. */
  disabled?: boolean;
  /** Prevents digit changes while retaining form submission; defaults to false. */
  readOnly?: boolean;
  /** Marks the boxes invalid; defaults to the error or surrounding Field state. */
  invalid?: boolean;
  /** Error message displayed below the boxes and associated with each digit. */
  error?: string;
  /** Hides digits using password inputs; defaults to false. */
  masked?: boolean;
  /** Requires every digit before submission; inherits Field state, otherwise false. */
  required?: boolean;
}
/** Collects a code in labelled digit boxes with paste, SMS autofill and a single submitted value. */
export function PinInput({ label, length = 6, value, defaultValue = "", onValueChange, onComplete, name, form, size = "default", disabled: suppliedDisabled, readOnly, invalid: suppliedInvalid, error, masked, required: suppliedRequired, className, id: suppliedId, onKeyDown, onPaste, "aria-describedby": describedBy, "aria-labelledby": labelledBy, "aria-label": ariaLabel, ...props }: PinInputProps) {
  const field = useField();
  const m = useLocale().messages.forms;
  const auto = useId();
  const id = suppliedId ?? field.id ?? auto;
  const disabled = suppliedDisabled ?? field.disabled;
  const invalid = suppliedInvalid ?? (!!error || field.invalid);
  const required = suppliedRequired ?? field.required;
  const [own, setOwn] = useState(() => ({ slots: pinSlots(value ?? defaultValue, length), emitted: value ?? defaultValue }));
  const slots = own.slots.length === length && (value === undefined || value === own.emitted) ? own.slots : pinSlots(value ?? pinCode(own.slots), length);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const hidden = useRef<HTMLInputElement>(null);
  const latest = useRef({ value, defaultValue, length });
  latest.current = { value, defaultValue, length };
  const complete = pinComplete(slots);
  const code = pinCode(slots);
  useEffect(() => {
    const owner = hidden.current?.form;
    if (!owner) return;
    return onFormReset(owner, () => {
      const { value, defaultValue, length } = latest.current;
      const reset = value ?? defaultValue;
      setOwn({ slots: pinSlots(reset, length), emitted: reset });
    });
  }, []);
  useEffect(() => {
    inputs.current[0]?.setCustomValidity(required && !complete ? m.pinIncomplete(length) : "");
  }, [complete, required, length, m]);
  const apply = (next: PinChange) => {
    const nextCode = pinCode(next.slots);
    const changed = slots.some((digit, index) => digit !== next.slots[index]);
    if (changed) {
      setOwn({ slots: next.slots, emitted: nextCode });
      onValueChange?.(nextCode);
      if (pinComplete(next.slots)) onComplete?.(nextCode);
    }
    inputs.current[next.focus]?.focus();
    inputs.current[next.focus]?.select();
  };
  const errorId = error ? `${id}-error` : undefined;
  return <div {...props} id={`${id}-group`} className={cx("fx-pin", className)} data-size={size}>
    <div role="group" aria-label={ariaLabel ?? (labelledBy || field.labelId ? undefined : label ?? m.verificationCode)} aria-labelledby={labelledBy ?? field.labelId} aria-describedby={[describedBy, field.hintId, field.errorId, errorId].filter(Boolean).join(" ") || undefined} aria-invalid={invalid || undefined} className="fx-pin-boxes" onKeyDown={event => {
      onKeyDown?.(event);
      if (event.defaultPrevented || event.nativeEvent.isComposing || disabled || readOnly) return;
      const index = inputs.current.indexOf(event.target as HTMLInputElement);
      if (index < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
      const next = pinKey(slots, index, event.key, readingDirection(event.currentTarget));
      if (next) { event.preventDefault(); apply(next); }
    }} onPaste={event => {
      onPaste?.(event);
      if (event.defaultPrevented || disabled || readOnly) return;
      event.preventDefault();
      apply(pinInput(slots, 0, event.clipboardData.getData("text"), true));
    }}>
      {slots.map((digit, index) => <input key={index} ref={node => { inputs.current[index] = node; }} id={index === 0 ? id : `${id}-${index}`} className="fx-pin-digit" type={masked ? "password" : "text"} inputMode="numeric" autoComplete={index === 0 ? "one-time-code" : "off"} aria-label={m.pinDigit(index + 1, length)} aria-invalid={invalid || undefined} aria-describedby={[describedBy, field.hintId, field.errorId, errorId].filter(Boolean).join(" ") || undefined} value={digit} disabled={disabled} readOnly={readOnly} required={required} form={form} pattern="[0-9]" onFocus={event => event.currentTarget.select()} onClick={event => event.currentTarget.select()} onChange={event => {
        const native = event.nativeEvent as InputEvent;
        if (!disabled && !readOnly) apply(pinInput(slots, index, pinInputText(event.currentTarget.value, native.inputType, native.data)));
      }} />)}
    </div>
    <input ref={hidden} type="hidden" name={name} form={form} disabled={disabled} value={code} />
    {error && <p id={errorId} className="fx-form-error" role="alert"><Icon name="alert" size={14} />{error}</p>}
  </div>;
}
