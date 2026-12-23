"use client";

import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { optionMove, type LayoutOption } from "./layout-state";
import type { MenuSearch } from "./overlay";
import { onFormReset } from "./form-reset";
import { useLocale } from "./locale";
import type { ControlSize } from "./vocabulary";
import { Person } from "./Avatar";
import { Tag } from "./Marks";
import type { PersonHue } from "./person-hues";

export interface PaletteItemProps extends Omit<ComponentProps<"button">, "children"> {
  /** Decorative icon displayed before the label. */
  icon?: ReactNode;
  /** Item name displayed and used as the default drag payload. */
  label: string;
  /** Tooltip text; falls back to label. */
  hint?: string;
  /** Called when the item is activated by click, Enter or Space. */
  onInsert: () => void;
  /** Control size register; defaults to "default". */
  size?: ControlSize;
  /** "row" (the icon, the name and a grip) or "tile" (the icon over the name, two to a row in `PaletteTiles`); defaults to "row". */
  variant?: "row" | "tile";
}
/** Native button activation supplies Enter, Space and click. Dragging is an
 * additional path, never the only one. Products can replace the drag payload. */
export function PaletteItem({ icon, label, hint, onInsert, size = "default", variant = "row", disabled, className, onClick, onDragStart, ...props }: PaletteItemProps) {
  return <button {...props} type="button" className={cx("fx-palette-item", className)} data-size={size} data-variant={variant === "tile" ? "tile" : undefined} disabled={disabled} draggable={!disabled} title={hint ?? label}
    onClick={event => { onClick?.(event); if (!event.defaultPrevented && !disabled) onInsert(); }}
    onDragStart={event => { event.dataTransfer.setData("text/plain", label); event.dataTransfer.effectAllowed = "copy"; onDragStart?.(event); }}>
    {icon && <span className="fx-layout-icon" aria-hidden="true">{icon}</span>}<span className="fx-palette-item-label">{label}</span>
    <span className="fx-palette-item-grip" aria-hidden="true"><Icon name="grip" /></span>
  </button>;
}
export interface PaletteTilesProps extends ComponentProps<"div"> {
  /** Names the group of things to add, such as "Add a block". */
  label: string;
}
/** A builder's things to add as tiles, two to a row: `PaletteItem`s with `variant="tile"`. */
export function PaletteTiles({ label, className, ...props }: PaletteTilesProps) {
  return <div {...props} role="group" aria-label={label} className={cx("fx-palette-tiles", className)} />;
}

export interface BuilderOption extends LayoutOption {
  /** Decorative icon displayed before the label. */
  icon?: ReactNode;
  /** Secondary text displayed beside the option label. */
  hint?: string;
}
export interface OptionListProps extends Omit<ComponentProps<"div">, "defaultValue" | "onChange" | "children"> {
  /** Builder choices in display order. */
  items: readonly BuilderOption[];
  /** Accessible name of the listbox. */
  label: string;
  /** Controlled selected value; pair with onValueChange. */
  value?: string;
  /** Initial selection when value is not supplied. */
  defaultValue?: string;
  /** Called with the next selected value after a user change. */
  onValueChange?: (value: string) => void;
  /** Selection treatment; "ink" keeps person hues distinct from selection. */
  tone?: "ink";
  /** Control size register; defaults to "default". */
  size?: ControlSize;
  /** Form field name used when submitting the value. */
  name?: string;
  /** ID of the form that owns the submitted input. */
  form?: string;
  /** Disables user interaction. */
  disabled?: boolean;
  /** Keeps the value visible while preventing changes. */
  readOnly?: boolean;
  /** Content shown when there are no options; defaults to "No options available.". */
  empty?: ReactNode;
}
/** Single-select listbox with manual activation: arrows move focus, Enter or
 * Space chooses. A person keeps their own hue; the selected edge stays ink.
 * The hidden input posts the value and participates in an uncontrolled reset. */
export function OptionList({ items, label, value, defaultValue, onValueChange, tone = "ink", size = "default", name, form, disabled, readOnly, empty, className, onKeyDown, onFocus, ref, id: suppliedId, ...props }: OptionListProps) {
  const auto = useId();
  const id = suppliedId ?? auto;
  const m = useLocale().messages.pickers;
  const node = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [own, setOwn] = useState(defaultValue);
  const selected = value === undefined ? own : value;
  const [focused, setFocused] = useState<string>();
  const enabled = items.filter(item => !item.disabled);
  const active = enabled.find(item => item.value === focused)?.value ?? enabled.find(item => item.value === selected)?.value ?? enabled[0]?.value;
  const search = useRef<MenuSearch>({ text: "", at: 0 });
  const optionId = (itemValue: string) => `${id}-option-${items.findIndex(item => item.value === itemValue)}`;
  useEffect(() => {
    const owner = input.current?.form;
    if (!owner) return;
    return onFormReset(owner, () => { if (value === undefined) setOwn(defaultValue); setFocused(undefined); });
  }, [value, defaultValue, form]);
  useEffect(() => {
    const option = active === undefined ? null : document.getElementById(optionId(active));
    const list = node.current;
    if (!option || !list || document.activeElement !== list) return;
    const bounds = list.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    if (row.top < bounds.top + 4) list.scrollTop += row.top - bounds.top - 4;
    if (row.bottom > bounds.bottom - 4) list.scrollTop += row.bottom - bounds.bottom + 4;
  }, [active, items, id]);
  const select = (next: string) => {
    if (disabled || readOnly || !enabled.some(item => item.value === next)) return;
    if (value === undefined) setOwn(next);
    if (next !== selected) onValueChange?.(next);
  };
  return <>
    <input ref={input} type="hidden" name={name} form={form} value={selected ?? ""} disabled={disabled} />
    <div {...props} ref={element => { node.current = element; if (typeof ref === "function") return ref(element); if (ref) ref.current = element; }} id={id}
      className={cx("fx-option-list", className)} role="listbox" aria-label={label} aria-disabled={disabled || undefined} aria-readonly={readOnly || undefined}
      aria-activedescendant={!disabled && active !== undefined ? optionId(active) : undefined} tabIndex={disabled ? -1 : 0} data-tone={tone} data-size={size}
      onFocus={event => { onFocus?.(event); if (!event.defaultPrevented) search.current = { text: "", at: 0 }; }}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (event.defaultPrevented || disabled || event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); if (active !== undefined) select(active); return; }
        const next = optionMove(items, active, event.key, search.current, Date.now());
        search.current = next.search;
        if (next.handled) event.preventDefault();
        if (next.value !== undefined) setFocused(next.value);
      }}>
      {items.map(item => <div key={item.value} id={optionId(item.value)} className="fx-builder-option" role="option" aria-selected={item.value === selected} aria-disabled={item.disabled || disabled || undefined} data-active={item.value === active || undefined}
        onClick={() => { if (disabled || item.disabled) return; node.current?.focus({ preventScroll: true }); setFocused(item.value); select(item.value); }}>
        {item.icon && <span className="fx-layout-icon" aria-hidden="true">{item.icon}</span>}
        <span className="fx-builder-option-label" title={item.label}>{item.label}</span>{item.hint && <span className="fx-builder-option-hint" title={item.hint}>{item.hint}</span>}
      </div>)}
    </div>
    {items.length === 0 && <p className="fx-option-empty" role="status">{empty === undefined ? m.noOptionsAvailable : empty}</p>}
  </>;
}
export interface SignerField {
  /** The field's name as the product counts it: "Signature", "2 Initials". */
  label: string;
  /** Decorative icon for the kind of field. */
  icon?: ReactNode;
}
export interface SignerTileProps extends Omit<ComponentProps<"section">, "children" | "title"> {
  /** The signer's name, beside their face; it also names the tile. */
  name: string;
  /** A second line under the name, such as their email. */
  detail?: ReactNode;
  /** The hue this signer wears on the surface (`resolvePersonHues`); their face and every field tag wear it. */
  hue: PersonHue;
  /** Fields are being placed for this signer. Drawn in ink, as OptionList's choice is: never their hue, which is
   * who they are, nor the accent (canon 6). It is not a control; the product chooses the signer elsewhere. */
  chosen?: boolean;
  /** What this signer has on the document, one tag each in their hue; the product groups and counts them. */
  fields?: readonly SignerField[];
  /** Trailing controls, such as remove. */
  actions?: ReactNode;
}
/** A signer in a builder: their face and name, their fields as tags in their hue, and an ink edge while fields
 * are being placed for them. */
export function SignerTile({ name, detail, hue, chosen, fields, actions, className, ...props }: SignerTileProps) {
  return <section {...props} className={cx("fx-signer-tile", className)} aria-label={name} aria-current={chosen || undefined} data-chosen={chosen || undefined}>
    <div className="fx-signer-tile-head"><Person name={name} detail={detail} hue={hue} size="lg" />{actions != null && <div className="fx-signer-tile-actions">{actions}</div>}</div>
    {fields && fields.length > 0 && <ul className="fx-signer-tile-fields">{fields.map((field, index) => <li key={`${field.label}-${index}`}><Tag person={hue} size="sm" icon={field.icon}>{field.label}</Tag></li>)}</ul>}
  </section>;
}
