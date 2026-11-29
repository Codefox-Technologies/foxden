"use client";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { formatString, type Answers, type AnswerValue, type Field, type FormDefinition, type Strings, type Theme } from "@codefoxai/pampas-core";
import { FieldShell } from "./fields";
import type { FieldComponents } from "./fields/types";
import { focusStack, focusWhenReady } from "./focus/stack";

const SINGLE_INPUT_TYPES = new Set<Field["type"]>([
  "short_text", "email", "phone", "url", "number", "date", "select", "yes_no", "rating", "opinion_scale",
]);
const SINGLE_CHOICE_TYPES = new Set<Field["type"]>(["select", "yes_no", "rating", "opinion_scale", "picture_choice"]);
// long enough for the selection commit (the filled cap / doubled ring) to register
// before the stage travels — Formbricks lands at 350ms, Quillforms at 600ms
const AUTO_ADVANCE_MS = 350;

function isTextEntryTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  if (element.tagName === "TEXTAREA" || element.isContentEditable) return true;
  if (element.tagName !== "INPUT") return false;
  const type = (element as HTMLInputElement).type;
  return !["button", "checkbox", "color", "file", "radio", "range", "reset", "submit"].includes(type);
}

function isActionTarget(target: EventTarget | null): boolean {
  const tagName = (target as HTMLElement | null)?.tagName;
  return tagName === "BUTTON" || tagName === "A";
}

export interface FocusLayoutProps {
  definition: FormDefinition;
  fields: Field[];
  visible: Set<string>;
  visited: string[];
  answers: Answers;
  setAnswer(fieldId: string, value: AnswerValue): void;
  errors: Record<string, string>;
  required: Set<string>;
  components: FieldComponents;
  locale: string;
  strings: Strings;
  theme: Theme;
  busy: boolean;
  isLast: boolean;
  beforeNav?: ReactNode;
  onActivate(fieldId: string): void;
  onBack(): void;
  onNext(): void;
  onSubmit(): void;
}

// The recap reads like the respondent's answer, never like stored ids: option ids become
// their labels, "other:" its typed text, a matrix "Row: Column", a date the form's locale.
function answerSummary(field: Field, value: AnswerValue | undefined, strings: Strings, locale: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "boolean") return value ? strings.yes : strings.no;
  const option = (id: string) => id.startsWith("other:") ? id.slice(6) : field.options?.find((o) => o.id === id)?.label ?? id;
  const column = (id: string) => field.columns?.find((c) => c.id === id)?.label ?? id;
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    if (field.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      try { return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`)); } catch { return value; }
    }
    return field.options?.length || field.allowOther ? option(value) : value;
  }
  if (Array.isArray(value)) return value.map((v) => typeof v === "string" ? option(v) : String(v)).join(", ");
  if ("e164" in value && typeof value.e164 === "string") return value.e164;
  if (field.type === "matrix") {
    return (field.rows ?? []).filter((r) => r.id in value).map((r) => {
      const cell = (value as Record<string, string | string[]>)[r.id];
      return `${r.label}: ${(Array.isArray(cell) ? cell : [cell]).map(column).join(", ")}`;
    }).join("; ");
  }
  return Object.values(value).flat().join(", ");
}

export default function FocusLayout({ definition, fields, visible, visited, answers, setAnswer, errors, required, components, locale, strings, theme, busy, isLast, beforeNav, onActivate, onBack, onNext, onSubmit }: FocusLayoutProps) {
  const stack = useMemo(() => focusStack(definition, visible, visited), [definition, visible, visited]);
  const activeRef = useRef<HTMLElement | null>(null);
  const activeFocusArmed = useRef(false); // focus moves only when the active question changes, never on mount
  const rootRef = useRef<HTMLDivElement | null>(null);
  const reduceMotion = useRef(false);
  const [pendingAdvance, setPendingAdvance] = useState<{ fieldId: string; value: AnswerValue } | null>(null);
  const fieldsById = useMemo(() => new Map(fields.map((field) => [field.id, field])), [fields]);
  const active = stack.activeId ? fieldsById.get(stack.activeId) : undefined;

  useEffect(() => {
    if (!activeFocusArmed.current) { activeFocusArmed.current = true; return; }
    activeRef.current?.scrollIntoView?.({ block: "start" });
    if (activeRef.current) return focusWhenReady(activeRef.current, { preventScroll: true });
  }, [stack.activeId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    reduceMotion.current = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;
    const viewport = window.visualViewport;
    const updateOffset = () => {
      const offset = Math.max(0, window.innerHeight - viewport.height);
      rootRef.current?.style.setProperty("--pf-vv-offset", `${offset}px`);
    };
    updateOffset();
    viewport.addEventListener("resize", updateOffset);
    return () => viewport.removeEventListener("resize", updateOffset);
  }, []);

  useEffect(() => {
    if (!pendingAdvance) return;
    if (active?.id !== pendingAdvance.fieldId || reduceMotion.current || isLast) {
      setPendingAdvance(null);
      return;
    }
    if (!Object.is(answers[pendingAdvance.fieldId], pendingAdvance.value)) return;
    const timer = setTimeout(() => {
      setPendingAdvance(null);
      onNext();
    }, AUTO_ADVANCE_MS);
    return () => clearTimeout(timer);
  }, [active?.id, answers, isLast, onNext, pendingAdvance]);

  if (!active) return null;

  const ActiveComponent = components[active.type];
  const id = `pf-${active.id}`;
  const activeEntry = stack.entries.at(-1);
  const progressStyle = theme.progressStyle;
  // Progress counts only questions already passed, over passed + this one + the visible
  // questions still ahead. Logic revealing a question can only add ahead, so it never leaps,
  // and it never reads 100% while a question is still open (the end screen is the 100%).
  // "Question X of Y" only when no rule can change Y; otherwise a percentage.
  const total = definition.fields.length;
  const activeIndex = definition.fields.findIndex((field) => field.id === active.id);
  const passed = stack.entries.length - 1;
  const ahead = definition.fields.slice(activeIndex + 1).filter((field) => visible.has(field.id)).length;
  const percent = Math.round((passed / (passed + 1 + ahead)) * 100);
  const progress = definition.logic.length
    ? formatString(strings.focusProgressPercent, { percent })
    : formatString(strings.focusProgress, { current: Math.max(1, definition.fields.filter((field) => visible.has(field.id)).findIndex((field) => field.id === active.id) + 1), total: visible.size });
  const outline = theme.buttonStyle === "outline";
  const primaryClass = `pf-button${outline ? " pf-button--outline" : ""}`;
  const staticContinue = activeEntry?.kind === "statement";

  const changeActiveAnswer = (value: AnswerValue) => {
    setAnswer(active.id, value);
    if (SINGLE_CHOICE_TYPES.has(active.type)) setPendingAdvance({ fieldId: active.id, value });
  };

  const advance = () => {
    if (busy) return;
    if (isLast) onSubmit();
    else onNext();
  };

  const handleChoiceHotkey = (key: string): boolean => {
    if ((active.type === "rating" || active.type === "opinion_scale") && /^[0-9]$/.test(key)) {
      const n = Number(key);
      const min = active.scale?.min ?? (active.type === "rating" ? 1 : 0);
      const max = active.scale?.max ?? (active.type === "rating" ? 5 : 10);
      if (n < min || n > max) return false;
      changeActiveAnswer(n);
      return true;
    }
    if (!/^[a-z]$/i.test(key)) return false;
    const index = key.toUpperCase().charCodeAt(0) - 65;
    if (active.type === "yes_no") {
      if (index > 1) return false;
      changeActiveAnswer(index === 0);
      return true;
    }
    // No ranking here: its §5 value is always a complete permutation, and one letter press
    // could only commit a partial array — buttons are the mechanism (ruling 16).
    if (!["select", "multi_select", "picture_choice"].includes(active.type)) return false;
    const option = active.options?.[index];
    if (!option) return false;
    if (active.type === "multi_select") {
      const selected = Array.isArray(answers[active.id]) ? answers[active.id] as string[] : [];
      changeActiveAnswer(selected.includes(option.id) ? selected.filter((id) => id !== option.id) : [...selected, option.id]);
    } else {
      changeActiveAnswer(option.id);
    }
    return true;
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || isActionTarget(event.target)) return;
    if (event.key === "Enter") {
      // a one-line input inside a compound question (an address part) advances too
      const oneLine = isTextEntryTarget(event.target) && (event.target as HTMLElement).tagName === "INPUT";
      if (SINGLE_INPUT_TYPES.has(active.type) || oneLine || ((event.metaKey || event.ctrlKey) && !SINGLE_INPUT_TYPES.has(active.type))) {
        event.preventDefault();
        advance();
      }
      return;
    }
    if (isTextEntryTarget(event.target)) return;
    if (handleChoiceHotkey(event.key)) event.preventDefault();
  };

  return (
    <div ref={rootRef} className="pf-focus" onKeyDown={handleKeyDown}>
      <span className="pf-sr-only pf-focus-live" aria-live="polite" aria-atomic="true">{active.label}</span>
      {stack.entries.length === 1 && theme.logo && <img className="pf-logo pf-focus-logo" src={theme.logo} alt="" />}
      <div className="pf-focus-stack">
        {stack.entries.slice(0, -1).map((entry) => {
          const field = fieldsById.get(entry.fieldId);
          if (!field) return null;
          const summary = answerSummary(field, answers[field.id], strings, locale);
          return (
            <button key={field.id} type="button" className={`pf-focus-entry pf-focus-entry--previous pf-focus-entry--${entry.kind}`} onClick={() => onActivate(field.id)} disabled={busy}>
              <span className="pf-focus-summary-label">{field.label}</span>
              {summary && <span className="pf-focus-summary-answer">{summary}</span>}
            </button>
          );
        })}
        {/* keyed by the active field: each question mounts fresh, so the stage-entry
            animation plays on every advance, not just the first mount */}
        <article key={active.id} ref={activeRef} className={`pf-focus-entry pf-focus-entry--active pf-focus-entry--${activeEntry?.kind ?? "field"}${active.layout.splitImageUrl ? " pf-focus-entry--split" : ""}`} data-focus-active={active.id} tabIndex={-1}>
          <div className="pf-focus-question">
            <FieldShell field={active} required={required.has(active.id)} error={errors[active.id]} id={id}>
              <ActiveComponent field={active} value={answers[active.id]} onChange={changeActiveAnswer} error={errors[active.id]} required={required.has(active.id)} strings={strings} id={id} locale={locale} />
            </FieldShell>
          </div>
          {active.layout.splitImageUrl && <img className="pf-focus-split-image" src={active.layout.splitImageUrl} alt="" />}
        </article>
      </div>

      {beforeNav}
      <div className="pf-focus-nav">
        {progressStyle !== "none" && total > 1 && (
          <div className={`pf-focus-progress${progressStyle === "bar" ? "" : " pf-focus-progress--text"}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={progress}>
            {progressStyle !== "bar" && <span className="pf-focus-progress-text">{progress}</span>}
            <span className="pf-focus-progress-track"><span className="pf-focus-progress-bar" style={{ width: `${percent}%` }} /></span>
          </div>
        )}
        {total > 1 && progressStyle !== "steps" && progressStyle !== "time" && <span className="pf-sr-only">{progress}</span>}
        <div className="pf-focus-nav-buttons">
          {stack.entries.length > 1 && <button type="button" className="pf-button pf-button--secondary" onClick={onBack} disabled={busy}>{strings.back}</button>}
          {/* the hint only where a bare Enter actually advances (see handleKeyDown) */}
          {SINGLE_INPUT_TYPES.has(active.type) && (
            <span className="pf-enter-hint" aria-hidden="true">{strings.enterHint} <kbd>↵</kbd></span>
          )}
          {isLast
            ? <button key="submit" type="button" className={primaryClass} onClick={onSubmit} disabled={busy}>{busy ? strings.submitting : strings.submit}</button>
            : <button key="next" type="button" className={primaryClass} onClick={onNext} disabled={busy}>{staticContinue ? strings.continue : strings.next}</button>}
        </div>
      </div>
    </div>
  );
}
