"use client";

import { useToastError } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { CopyButton } from "@brand/react/copy";
import { cx } from "@/components/ui";
import { externalHref } from "@/lib/utils";
import { Select } from "@brand/react/controls";

export type InlineOption = { value: string; label: string };

type InlineInputType = "text" | "email" | "tel" | "url" | "number" | "date";

/**
 * Why the box cannot be saved as it stands, or null when it can. Only a number
 * or date box is judged: half-typed, it reads as "", which would save as a
 * cleared field. Every other box saves what was typed, as it always has. An
 * email box reports bad input for an address whose domain the browser cannot
 * encode (Firefox), and the server accepts that address.
 */
export function unfinishedEntry(inputType: InlineInputType, validity: { badInput: boolean }): string | null {
  if (!validity.badInput || (inputType !== "number" && inputType !== "date")) return null;
  return inputType === "date" ? "That isn't a complete date." : "That isn't a number.";
}

/**
 * A displayed value that turns into an inline editor on double-click (or a click
 * on its pencil), saves via a bound server action on Enter/blur (Escape cancels),
 * and optimistically shows the new value. `options` makes it a <select>. Keeps a
 * copy button alongside when `copyable`. The read markup mirrors the surrounding
 * <dd> so nothing shifts until you actually edit.
 */
export function InlineEdit({
  value,
  action,
  label,
  options,
  placeholder,
  copyable = false,
  inputType = "text",
  linkLabel,
  display,
  multiline = false,
  className,
}: {
  value: string | null | undefined;
  /** Bound to (id, field) on the server; receives the new value. */
  action: (value: string) => Promise<{ error?: string } | void>;
  label: string;
  /** Present => render a <select> of these options (current value auto-added). */
  options?: InlineOption[];
  placeholder?: string;
  copyable?: boolean;
  /** `number` and `date` save what the browser's own control holds: a plain number, or YYYY-MM-DD. */
  inputType?: InlineInputType;
  /** When set, read mode renders the value as a LinkedIn link with this text
   * (falling back to "-" when the URL isn't valid). Edit mode edits the raw URL. */
  linkLabel?: string;
  /** What read mode shows for the saved value instead of its text: a chip, a link (a custom field, Corwin). */
  display?: ReactNode;
  /** A box several lines tall (a long-text custom field, Corwin): Enter starts a line, Ctrl or Cmd+Enter and leaving the box save. */
  multiline?: boolean;
  className?: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [current, setCurrent] = useState(value ?? "");
  const [draft, setDraft] = useState(value ?? "");
  const [error, setError] = useState<string | null>(null);
  const toastWords = useTranslations("common.toast");
  const fail = useToastError();
  // The half-typed guard's sentence, kept apart from a refused save's, which
  // read mode goes on showing: this one is said only in the open box, and only
  // until the box is put right.
  const [unfinished, setUnfinished] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(null);
  const cancelled = useRef(false);

  // Reconcile with server state after a router.refresh() (or an edit elsewhere),
  // but never yank the field out from under an in-progress edit.
  useEffect(() => {
    if (!editing) setCurrent(value ?? "");
  }, [value, editing]);

  // Current value may be free text not in the option list (e.g. a CSV import);
  // keep it selectable so editing never silently drops it.
  const opts =
    options && current && !options.some((o) => o.value === current)
      ? [{ value: current, label: current }, ...options]
      : options;

  const labelFor = (v: string) =>
    (opts?.find((o) => o.value === v)?.label ?? v) || "";

  const open = () => {
    cancelled.current = false;
    setDraft(current);
    setError(null);
    setUnfinished(null);
    setEditing(true);
  };

  const save = (next: string) => {
    const trimmed = next.trim();
    if (trimmed === (current ?? "")) {
      setEditing(false);
      return;
    }
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof action>>;
      try {
        res = await action(trimmed);
      } catch (error) {
        // Stays open with what was typed; the toast says why.
        fail(toastWords("failed"), error);
        return;
      }
      if (res && res.error) {
        setError(res.error);
        return; // stay open so the value isn't lost
      }
      setCurrent(trimmed);
      setEditing(false);
      router.refresh();
    });
  };

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  if (editing) {
    // The save is a server round-trip with the field disabled for its whole
    // length, and a disabled field that looks exactly like an enabled one is
    // the page going dead under your hands. It dims instead, in the chassis'
    // own duration, so the wait is visible without anything moving.
    const shared = cx(
      "min-h-8 w-full rounded-lg border border-ring bg-card px-2 py-1 text-sm shadow-xs focus-visible:ring-ring/30 focus-visible:ring-[3px] focus-visible:outline-none",
      "transition-opacity",
      pending && "opacity-60",
    );
    const said = unfinished ?? error;
    return (
      <span className="block" aria-busy={pending}>
        {opts ? (
          <Select
            ref={inputRef as React.RefObject<HTMLSelectElement>}
            aria-label={label}
            // The suite's select (its chevron, border and focus ring), at the
            // small register the inline field sits in.
            className={cx(
              "fx-select fx-input-sm transition-opacity",
              pending && "opacity-60",
            )}
            defaultValue={draft}
            disabled={pending}
            onChange={(e) => save(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                // Stopped, so a dialog or drawer around the box stays open.
                e.preventDefault();
                setEditing(false);
              }
            }}
            onBlur={() => {
              // Don't close mid-save: a select splits save (onChange) from close
              // (blur), and disabled={pending} itself fires blur — closing here
              // would hide a save error that arrives after the transition.
              if (!pending) setEditing(false);
            }}
          >
            <option value="">—</option>
            {opts.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        ) : multiline ? (
          <textarea
            ref={inputRef as React.RefObject<HTMLTextAreaElement>}
            aria-label={label}
            rows={4}
            className={shared}
            defaultValue={draft}
            placeholder={placeholder}
            disabled={pending}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancelled.current = true;
                e.currentTarget.blur();
              }
            }}
            onBlur={(e) => {
              if (cancelled.current) setEditing(false);
              else save(e.target.value);
            }}
          />
        ) : (
          <input
            ref={inputRef as React.RefObject<HTMLInputElement>}
            aria-label={label}
            type={inputType}
            className={shared}
            defaultValue={draft}
            placeholder={placeholder}
            disabled={pending}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                // Half-typed, the box keeps focus and says why, rather than
                // leave it for the page.
                const why = unfinishedEntry(inputType, e.currentTarget.validity);
                if (why) setUnfinished(why);
                else (e.target as HTMLInputElement).blur();
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancelled.current = true;
                (e.target as HTMLInputElement).blur();
              }
            }}
            onBlur={(e) => {
              if (cancelled.current) {
                setEditing(false);
                return;
              }
              // Half-typed: stay open and say so, rather than clear the field.
              const why = unfinishedEntry(inputType, e.target.validity);
              setUnfinished(why);
              if (!why) save(e.target.value);
            }}
          />
        )}
        {said ? <span className="mt-0.5 block text-xs text-danger-600" role="alert">{said}</span> : null}
      </span>
    );
  }

  const has = Boolean(current);
  const href = linkLabel ? externalHref(current) : null;
  return (
    <span className={cx("group/inline inline-flex items-center gap-1", className)}>
      <span
        onDoubleClick={open}
        title={`Double-click to edit ${label}`}
        className={cx("cursor-text", (linkLabel ? !href : !has) && "text-muted-foreground")}
      >
        {linkLabel ? (
          href ? (
            <a href={href} target="_blank" rel="noreferrer" className="text-accent-700 hover:underline">
              {linkLabel}
            </a>
          ) : (
            "-"
          )
        ) : has ? (
          // The server draws `display` for the stored value; while a save's
          // refresh is on its way, the typed text shows instead.
          display && current === (value ?? "") ? (
            display
          ) : options ? (
            labelFor(current)
          ) : (
            current
          )
        ) : (
          "-"
        )}
      </span>
      {copyable && has ? <CopyButton value={current} label={`Copy ${label}`} /> : null}
      <button
        type="button"
        onClick={open}
        aria-label={`Edit ${label}`}
        title={`Edit ${label}`}
        // Zero-alpha until the row is hovered — focus-visible too, or a keyboard
        // user tabs onto an empty box and never sees what it edits. A device
        // with no hover never reaches that state at all, and double-click is
        // not a gesture a finger makes, so on a touch screen this was the only
        // way to edit a field and it was drawn in transparent ink: there, it
        // starts visible.
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/0 fx-press group-hover/inline:text-muted-foreground/60 hover:bg-secondary hover:!text-foreground focus-visible:bg-secondary focus-visible:!text-foreground [@media(hover:none)]:size-8 [@media(hover:none)]:text-muted-foreground/60"
      >
        <Pencil className="size-3" />
      </button>
      {/* A save error can land after blur has already closed the editor; keep it
          visible in read mode so a failed save is never silent. */}
      {error ? <span className="ml-1 text-xs text-danger-600" role="alert">{error}</span> : null}
    </span>
  );
}
