"use client";
import type { ClipboardEvent, FocusEvent } from "react";
import { ListEditor } from "@/packages/brand/react/ListEditor";
import { originRow, readOrigin, splitOrigins, type OriginRow } from "./origins-draft";

/**
 * The sites the widget may load on, one row each.
 *
 * It was one `<textarea>` whose lines the operator had to separate by hand.
 * The rows are the den library's `ListEditor` now — which was promoted out of
 * this very component, so this is Culpeo adopting back the shared version: one
 * row per entry, live validation that is also native custom validity (so Enter
 * and the form's save button honour the same refusal), Enter opening the next
 * row, and the added or emptied row taking focus.
 *
 * Two behaviours are Culpeo's and have no home in the shared control, so they
 * are delegated from its root — paste and blur both bubble:
 *
 * - **A paste of any shape fills a row each.** The operator pasting four sites
 *   out of a spreadsheet is the case this control exists for, and it is the one
 *   the textarea handled worst.
 * - **Leaving a row rewrites it as the origin that will be stored**, so what is
 *   on screen is what the server will keep.
 *
 * The rule itself is unchanged and still the server's: `origins-draft.ts`.
 */
export function OriginList({
  rows,
  max,
  problems,
  disabled,
  onChange,
}: {
  rows: readonly OriginRow[];
  max: number;
  /** By row id, from `originProblems` — the form needs the same map to block its save. */
  problems: Record<string, string>;
  disabled?: boolean;
  onChange: (rows: OriginRow[]) => void;
}) {
  const listed = rows.filter((row) => row.text.trim()).length;

  /* The shared control speaks in strings; the form speaks in rows, because its
     problems are keyed by a stable id. Position is the join: a row keeps its id
     where one is already there, and a new position gets a new row. */
  const toRows = (next: readonly string[]) =>
    next.map((text, index) => (rows[index] ? { ...rows[index], text } : originRow(text)));

  /** Replace the row at `index` with none, one or many — remove, edit and paste. */
  const splice = (index: number, replacement: OriginRow[]) =>
    onChange([...rows.slice(0, index), ...replacement, ...rows.slice(index + 1)]);

  /** Which row an event inside the list came from. */
  const rowOf = (target: EventTarget | null, root: HTMLElement) => {
    const inputs = [...root.querySelectorAll<HTMLInputElement>('input:not([type="hidden"])')];
    const at = inputs.indexOf(target as HTMLInputElement);
    return at < 0 ? null : at;
  };

  return (
    <div className="settings-origins">
      <ListEditor
        label="Allowed origins"
        value={rows.map((row) => row.text)}
        onValueChange={(next) => onChange(toRows(next))}
        validate={(_value, index) => problems[rows[index]?.id ?? ""] ?? null}
        placeholder="https://www.example.com"
        inputMode="url"
        max={max}
        disabled={disabled}
        addLabel="Add an origin"
        onPaste={(event: ClipboardEvent<HTMLDivElement>) => {
          const index = rowOf(event.target, event.currentTarget);
          if (index === null) return;
          const parts = splitOrigins(event.clipboardData.getData("text"));
          // One origin is an ordinary paste into the field; several fill a row each.
          if (parts.length < 2) return;
          event.preventDefault();
          splice(index, parts.map((part) => originRow(part)));
        }}
        onBlur={(event: FocusEvent<HTMLDivElement>) => {
          const index = rowOf(event.target, event.currentTarget);
          if (index === null) return;
          const row = rows[index];
          if (!row) return;
          const { origin } = readOrigin(row.text);
          if (origin && origin !== row.text) splice(index, [{ ...row, text: origin }]);
        }}
      />
      <p className="fx-hint">
        {listed} of {max} listed
        {listed === 0 ? ", so the widget cannot load on any site yet" : ""}. Scheme and host only:{" "}
        <code>https://*.example.com</code> matches subdomains, not the apex, and HTTP is allowed for
        localhost only. Paste a list and it fills a row each.
      </p>
    </div>
  );
}
