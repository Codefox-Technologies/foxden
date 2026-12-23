"use client";
import type { ClipboardEvent, FocusEvent } from "react";
import { ListEditor } from "@/packages/brand/react/ListEditor";
import { originRow, readOrigin, splitOrigins, type OriginRow } from "./origins-draft";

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
        label="Sites it may appear on"
        value={rows.map((row) => row.text)}
        onValueChange={(next) => onChange(toRows(next))}
        validate={(_value, index) => problems[rows[index]?.id ?? ""] ?? null}
        placeholder="https://www.example.com"
        inputMode="url"
        max={max}
        disabled={disabled}
        addLabel="Add a site"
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
        {listed === 0 ? "Without one, the chat works on its own page only. " : ""}The address with https and no path;{" "}
        <code>https://*.example.com</code> covers every subdomain.
      </p>
    </div>
  );
}
