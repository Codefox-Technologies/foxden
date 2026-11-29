"use client";

import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./cx";
import { Button, IconButton } from "./controls";
import type { ControlSize } from "./vocabulary";
import { Field } from "./Form";
import { Input, Textarea } from "./inputs";
import { Icon } from "./icons";
import { isSubmitChord, SubmitChordHint } from "./submit-chord";
import { inlineEditState, inlineEditTransition, inlineNumberError, type InlineEditState } from "./inline-edit-state";
import { onFormReset } from "./form-reset";
import { useLocale } from "./locale";
import { motionMs } from "./motion-tokens";

/** How long a saved edit shows its tick, the fade included. */
const SAVED_MS = 1200;

export interface InlineEditProps extends Omit<ComponentProps<"div">, "defaultValue" | "onChange"> {
  /** Accessible edit action name and field label. */
  label: string;
  /** Controlled raw value; accepted changes are owned by the parent. */
  value?: string;
  /** Initial raw value for an uncontrolled editor. */
  defaultValue?: string;
  /** Called with the raw value after a successful save. */
  onValueChange?: (value: string) => void;
  /** Saves the raw draft; return an error or reject to keep the draft open. */
  onSave: (value: string) => void | { error?: string } | Promise<void | { error?: string }>;
  /** Formats a non-empty saved value for display only; the field and submitted value remain raw. */
  format?: (value: string) => ReactNode;
  /** Editor type; paragraphs save with Cmd/Ctrl+Enter. */
  kind?: "text" | "textarea" | "number";
  /** Read-view prompt and field placeholder when empty. */
  placeholder?: string;
  /** Returns a refusal before saving, or null/undefined when valid. */
  validate?: (value: string) => string | null | undefined;
  /** Uses a compact editor with inline actions for table cells; defaults to false. */
  cell?: boolean;
  /** Control size register; defaults to sm in a cell and default elsewhere. */
  size?: ControlSize;
  /** Type of the read view: "title" for a record's name in a card or page head (16px 600); defaults to "body". */
  variant?: "body" | "title";
  /** Disables editing and omits the value from form submission; defaults to false. */
  disabled?: boolean;
  /** Keeps the saved value visible and submitted without allowing edits; defaults to false. */
  readOnly?: boolean;
  /** Name of the hidden form input containing the saved raw value. */
  name?: string;
  /** ID of the form receiving the hidden input, if outside that form. */
  form?: string;
  /** Opens the editor on mount; defaults to false. */
  defaultEditing?: boolean;
  /** Focuses the field on mount when defaultEditing is true; defaults to false. */
  autoFocus?: boolean;
}
const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Edits a saved value in place with explicit save, draft-preserving refusals and Escape to cancel. */
export function InlineEdit({ label, value, defaultValue = "", onValueChange, onSave, format, kind = "text", placeholder: suppliedPlaceholder, validate, cell, size = cell ? "sm" : "default", variant = "body", disabled, readOnly, name, form, defaultEditing, autoFocus, className, onKeyDown, ref, ...props }: InlineEditProps) {
  const m = useLocale().messages.forms;
  const placeholder = suppliedPlaceholder ?? m.addValue;
  const [state, send] = useReducer(inlineEditTransition, value ?? defaultValue, (initial): InlineEditState => defaultEditing ? { ...inlineEditTransition(inlineEditState(initial), { type: "open", value: initial }), focus: autoFocus ? "field" : null } : inlineEditState(initial));
  const current = value ?? state.value;
  const read = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const hidden = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const alive = useRef(true);
  const id = useId();
  // A save lands with a tick in the pencil's place: drawn, held, then faded over --fx-motion.
  const [tick, setTick] = useState<"drawn" | "fade" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const editing = state.phase !== "read";
  const busy = state.phase === "saving";
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!tick || !root.current) return;
    const fade = Math.min(SAVED_MS, motionMs(root.current, "--fx-motion"));
    const timer = window.setTimeout(() => setTick(tick === "drawn" ? "fade" : null), tick === "drawn" ? SAVED_MS - fade : fade);
    return () => window.clearTimeout(timer);
  }, [tick]);
  useBeforePaint(() => {
    if (state.focus === "read") read.current?.focus();
    if (state.focus === "field") { field.current?.focus(); field.current?.select(); }
  }, [state.phase, state.focus, state.error]);
  useEffect(() => {
    const owner = hidden.current?.form;
    if (!owner) return;
    return onFormReset(owner, () => { if (!pending.current) send({ type: "cancel" }); });
  }, []);
  const save = async () => {
    if (pending.current || !editing || disabled || readOnly) return;
    const error = (kind === "number" ? inlineNumberError(state.draft, m) : undefined) || validate?.(state.draft);
    if (error) { send({ type: "refused", error }); field.current?.focus(); return; }
    pending.current = true;
    send({ type: "save" });
    let refusal: string | undefined;
    try { refusal = (await onSave(state.draft))?.error; }
    catch (error) { refusal = error instanceof Error && error.message ? error.message : m.saveFailed; }
    pending.current = false;
    if (!alive.current) return;
    if (refusal) send({ type: "refused", error: refusal });
    else { send({ type: "saved" }); setTick("drawn"); onValueChange?.(state.draft); }
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing || !editing) return;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      if (!pending.current) send({ type: "cancel" });
    } else if (event.target === field.current && event.key === "Enter" && (kind !== "textarea" || isSubmitChord(event))) {
      event.preventDefault(); event.stopPropagation(); void save();
    }
  };
  const fieldProps = { id, value: state.draft, onValueChange: (next: string) => send({ type: "change", value: next }), disabled: disabled || busy, readOnly, placeholder, size, ref: (node: HTMLInputElement | HTMLTextAreaElement | null) => { field.current = node; } };
  return <div {...props} ref={node => { root.current = node; if (typeof ref === "function") return ref(node); if (ref) ref.current = node; }} className={cx("fx-inline-edit", cell && "fx-inline-edit-cell", className)} data-size={size} data-kind={kind} data-variant={variant === "title" ? "title" : undefined} data-saved={!editing && tick || undefined} aria-busy={busy || undefined} onKeyDown={keys}>
    <input ref={hidden} type="hidden" name={name} form={form} value={current} disabled={disabled} />
    {!editing ? <button ref={read} type="button" className="fx-inline-read" aria-label={m.editValue(label)} aria-disabled={readOnly || undefined} disabled={disabled} title={current || placeholder} data-empty={!current || undefined} onClick={() => { if (!readOnly) { setTick(null); send({ type: "open", value: current }); } }}>
      <span className="fx-inline-value">{current ? (format ? format(current) : current) : placeholder}</span>{!disabled && !readOnly && <Icon name={tick && !editing ? "check" : "pencil"} className="fx-inline-pencil" />}
    </button> : <div className="fx-inline-editor">
      <Field label={label} error={state.error} className="fx-inline-field">
        {kind === "textarea" ? <Textarea {...fieldProps} rows={cell ? 1 : 3} /> : <Input {...fieldProps} inputMode={kind === "number" ? "decimal" : undefined} />}
      </Field>
      <div className="fx-inline-actions">
        {cell ? <><IconButton aria-label={m.saveValue(label)} title={m.save} className="fx-inline-action" variant="primary" disabled={disabled || readOnly} loading={busy} onClick={() => void save()} type="button"><Icon name="check" /></IconButton><IconButton aria-label={m.cancelEditing(label)} title={m.cancel} className="fx-inline-action" disabled={busy} onClick={() => send({ type: "cancel" })} type="button"><Icon name="x" /></IconButton></> : <><Button type="button" size={size} variant="primary" loading={busy} loadingLabel={m.saving} disabled={disabled || readOnly} onClick={() => void save()}>{m.save}{kind === "textarea" && <SubmitChordHint className="fx-kbd" />}</Button><Button type="button" size={size} variant="ghost" disabled={busy} onClick={() => send({ type: "cancel" })}>{m.cancel}</Button></>}
      </div>
    </div>}
    <span className="fx-controls-sr" role="status">{busy ? m.savingValue(label) : ""}</span>
  </div>;
}
