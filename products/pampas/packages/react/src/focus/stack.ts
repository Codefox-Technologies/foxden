"use client";
import type { FormDefinition } from "@codefoxai/pampas-core";

export interface FocusEntry {
  kind: "field" | "statement" | "section";
  fieldId: string;
}

export function focusStack(def: FormDefinition, visible: Set<string>, visited: string[]): { entries: FocusEntry[]; activeId: string | null } {
  const fields = new Map(def.fields.map((field) => [field.id, field]));
  const ordered: string[] = [];

  for (const fieldId of visited) {
    if (!visible.has(fieldId) || !fields.has(fieldId)) continue;
    const previous = ordered.indexOf(fieldId);
    if (previous >= 0) ordered.splice(previous, 1);
    ordered.push(fieldId);
  }

  const entries = ordered.map((fieldId): FocusEntry => {
    const type = fields.get(fieldId)?.type;
    return { kind: type === "statement" || type === "section" ? type : "field", fieldId };
  });

  return { entries, activeId: entries.at(-1)?.fieldId ?? null };
}

const NOT_TYPED = new Set(["button", "checkbox", "color", "file", "radio", "range", "reset", "submit", "image"]);

// Where focus lands when a question becomes active (Start, Enter, auto-advance): the
// question's first typing control when it has one, so the first keystroke is never lost;
// otherwise the stage itself, where the choice hotkeys listen.
export function focusTargetIn(stage: HTMLElement): HTMLElement {
  const first = stage.querySelector<HTMLInputElement | HTMLTextAreaElement>("input:not([type=hidden]), textarea");
  if (!first || first.disabled) return stage;
  return first.tagName === "TEXTAREA" || !NOT_TYPED.has((first as HTMLInputElement).type) ? first : stage;
}

// Focus the question's typing control, and if it is a lazy widget (address) whose chunk has
// not mounted yet, wait for its input to appear and move focus there, unless the respondent
// has already moved focus elsewhere. Returns a cleanup.
export function focusWhenReady(stage: HTMLElement, opts?: FocusOptions): () => void {
  const target = focusTargetIn(stage);
  target.focus(opts);
  if (target !== stage || typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(() => {
    if (document.activeElement !== stage && document.activeElement !== document.body) { observer.disconnect(); return; }
    const late = focusTargetIn(stage);
    if (late !== stage) { late.focus(opts); observer.disconnect(); }
  });
  observer.observe(stage, { childList: true, subtree: true });
  const timer = setTimeout(() => observer.disconnect(), 5000);
  return () => { observer.disconnect(); clearTimeout(timer); };
}
