"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** A control's name as its label says it: the label's own words, without the control, a hint or "(optional)". */
function labelOf(el: Control): string {
  const label = el.labels?.[0];
  if (label) {
    const copy = label.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("input, select, textarea, button, .fx-sr-only, .wl-muted").forEach((n) => n.remove());
    const words = (copy.textContent ?? "").replace(/\s+/g, " ").replace(/[:*]\s*$/, "").trim();
    if (words) return words;
  }
  return el.getAttribute("aria-label") ?? (el as HTMLInputElement).placeholder ?? "This field";
}

export function refusalFor(el: Control): string {
  const v = el.validity;
  const name = labelOf(el);
  const input = el as HTMLInputElement;
  if (v.valueMissing) {
    if (input.type === "checkbox") return `Tick "${name}" to go on.`;
    if (el instanceof HTMLSelectElement || input.type === "radio") return `Choose ${name.toLowerCase()} first.`;
    return `${name} is needed.`;
  }
  if (v.badInput) return `${name} needs a number.`;
  if (v.typeMismatch) return input.type === "email" ? `${name} needs an email address, like name@example.com.` : `${name} needs a web address, starting https://.`;
  if (v.patternMismatch) {
    if (input.title) return input.title;
    if (input.pattern.startsWith("[a-z][a-z0-9_]")) return "A key starts with a letter and uses a to z, 0 to 9 and _.";
    return `${name} isn't in the form it needs.`;
  }
  if (v.tooShort) return `${name} needs at least ${input.minLength} characters.`;
  if (v.rangeUnderflow) return `${name} can't be less than ${input.min}.`;
  if (v.rangeOverflow) return `${name} can't be more than ${input.max}.`;
  if (v.stepMismatch) return input.step === "1" || input.step === "" ? `${name} needs a whole number.` : `${name} needs a multiple of ${input.step}.`;
  return el.validationMessage || `${name} isn't right yet.`;
}

/**
 * The browser's `invalid` event is cancelled, so its bubble never shows and the form still doesn't submit. A
 * field in an open dialog gets its words inside the dialog, above the page.
 */
export function HouseRefusal() {
  const [shown, setShown] = useState<{ text: string; host: HTMLElement; top: number; left: number; width: number } | null>(null);
  const field = useRef<Control | null>(null);
  const pathname = usePathname();
  useEffect(() => setShown(null), [pathname]);

  useEffect(() => {
    let first = true;
    const place = (el: Control, text: string) => {
      const host = (el.closest("dialog[open]") as HTMLElement | null) ?? document.body;
      const r = el.getBoundingClientRect();
      const h = host === document.body ? { top: -window.scrollY, left: -window.scrollX } : host.getBoundingClientRect();
      setShown({ text, host, top: r.bottom - h.top + (host === document.body ? 0 : host.scrollTop) + 4, left: r.left - h.left, width: r.width });
    };
    const clear = () => {
      const el = field.current;
      field.current = null;
      if (el) {
        el.removeEventListener("input", onInput);
        el.removeEventListener("blur", clear);
      }
      setShown(null);
    };
    const onInput = () => {
      const el = field.current;
      if (el?.validity.valid) el.removeAttribute("aria-invalid");
      clear();
    };
    const onInvalid = (e: Event) => {
      const el = e.target as Control;
      if (!el.closest(".sx-cfg-page")) return;
      e.preventDefault();
      el.setAttribute("aria-invalid", "true");
      // Every invalid field fires in one go: the first is the one to fix first.
      if (!first) return;
      first = false;
      queueMicrotask(() => { first = true; });
      clear();
      field.current = el;
      el.focus();
      place(el, refusalFor(el));
      el.addEventListener("input", onInput);
      el.addEventListener("blur", clear);
    };
    const onResize = () => { if (field.current) place(field.current, refusalFor(field.current)); };
    document.addEventListener("invalid", onInvalid, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("invalid", onInvalid, true);
      window.removeEventListener("resize", onResize);
      clear();
    };
  }, []);

  if (!shown) return null;
  return createPortal(
    <p role="alert" className="fx-error sx-field-refusal" style={{ top: shown.top, left: shown.left, maxWidth: Math.max(shown.width, 240) }}>{shown.text}</p>,
    shown.host,
  );
}
