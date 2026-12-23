"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";
import { Tooltip } from "./Popover";
import { Segmented } from "./Filter";
import { readChoice, writeChoice } from "./storage";
import { onFormReset } from "./form-reset";
import { useLocale } from "./locale";
import type { ControlSize } from "./vocabulary";

/** One named view and its optional navigation destination. */
export interface ViewOption {
  /** Stable key for selection and persistence. */
  value: string;
  /** Visible and accessible name, retained when compact labels hide. */
  label: string;
  /** Decorative view icon from the shared icon set. */
  icon: ReactNode;
  /** Navigation destination; supply on every view or none. */
  href?: string;
}
export interface ViewSwitcherProps extends Omit<ComponentProps<"div">, "defaultValue"> {
  /** Accessible name of the view choices. */
  label?: string;
  /** Views in display order; supply href on every view for navigation, or none for radio choices. */
  views: readonly ViewOption[];
  /** Controlled view key, which takes precedence over a remembered choice. */
  value?: string;
  /** Initial uncontrolled view key; defaults to the first view. */
  defaultValue?: string;
  /** Called with the chosen view key. */
  onValueChange?: (value: string) => void;
  /** Optional local storage key for remembering the chosen view. */
  storageKey?: string;
  /** Name of the hidden input submitting the selected view key. */
  name?: string;
  /** ID of the form receiving the hidden input when rendered outside it. */
  form?: string;
  /** Control height and spacing register. */
  size?: ControlSize;
}
const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Switches between views as links or radio choices, with optional persistence. The words show whenever they fit; only when they would not do the icons stand alone, named by a tooltip. */
export function ViewSwitcher({ label: suppliedLabel, views, value, defaultValue, onValueChange, storageKey, name, form, size = "default", className, onClickCapture, ...props }: ViewSwitcherProps) {
  const m = useLocale().messages.navigation;
  const label = suppliedLabel ?? m.view;
  const [own, setOwn] = useState(defaultValue ?? views[0]?.value ?? "");
  const frame = useRef<HTMLDivElement>(null);
  const hidden = useRef<HTMLInputElement>(null);
  const [tip, setTip] = useState(label);
  const describe = (target: EventTarget) => {
    const name = (target as Element).closest(".fx-seg-item")?.textContent;
    if (name) setTip(name);
  };
  const [compact, setCompact] = useState(false);
  const values = views.map(view => view.value);
  const signature = JSON.stringify(values);
  const latest = useRef({ value, defaultValue, values });
  latest.current = { value, defaultValue, values };
  useEffect(() => {
    if (value === undefined && storageKey) {
      const remembered = readChoice(storageKey, latest.current.values);
      if (remembered !== undefined) setOwn(remembered);
    }
  }, [storageKey, signature, value]);
  useBeforePaint(() => {
    const node = frame.current;
    if (!node) return;
    // The words show whenever they fit the room the frame (or the toolbar band) gives them; only when they would
    // overflow do the icons stand alone.
    const host = node.parentElement?.closest<HTMLElement>(".fx-toolbar-band") ?? node.parentElement ?? node;
    const measure = () => {
      const seg = node.querySelector<HTMLElement>(".fx-seg");
      if (!seg) return;
      const was = node.hasAttribute("data-compact");
      node.removeAttribute("data-compact");
      node.setAttribute("data-measured", "");
      const over = seg.scrollWidth > Math.min(seg.clientWidth, node.clientWidth) + 1;
      node.toggleAttribute("data-compact", was);
      setCompact(over);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    if (host !== node) observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const owner = hidden.current?.form;
    if (!owner) return;
    return onFormReset(owner, () => {
      if (latest.current.value === undefined) setOwn(latest.current.defaultValue ?? latest.current.values[0] ?? "");
    });
  }, []);
  const selected = values.includes(value ?? own) ? value ?? own : values[0] ?? "";
  const pick = (next: string) => {
    if (value === undefined) setOwn(next);
    if (storageKey) writeChoice(storageKey, next);
    onValueChange?.(next);
  };
  const links = views.every(view => view.href !== undefined);
  if (!links && views.some(view => view.href !== undefined)) throw new Error("ViewSwitcher views must all have hrefs or all be choices.");
  const options = views.map(view => ({ value: view.value, label: "", ...(links ? { href: view.href! } : {}), icon: <span className="fx-view-content" data-view-label={view.label}><span className="fx-view-icon" aria-hidden="true">{view.icon}</span><span className="fx-view-label">{view.label}</span></span> }));
  return <div {...props} ref={node => {
    frame.current = node;
    if (typeof props.ref === "function") return props.ref(node);
    if (props.ref) props.ref.current = node;
  }} className={cx("fx-view-frame", className)} data-size={size} data-compact={compact || undefined} onClickCapture={event => {
    onClickCapture?.(event);
    if (event.defaultPrevented || !links) return;
    const link = (event.target as Element).closest("a");
    if (!link) return;
    const option = views.find(view => view.href === link.getAttribute("href"));
    if (option) pick(option.value);
  }}>
    <input ref={hidden} type="hidden" name={name} form={form} value={selected} />
    <Tooltip content={compact ? tip : null}><div className="fx-view-target" onPointerOver={event => describe(event.target)} onFocusCapture={event => describe(event.target)}>
    <Segmented label={label} options={options} value={selected} onValueChange={pick} size={size === "xs" || size === "sm" ? "sm" : "default"} className="fx-view-switcher" />
    </div></Tooltip>
  </div>;
}
