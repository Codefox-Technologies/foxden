"use client";

import { useEffect, useRef } from "react";
import { Segmented } from "@/packages/brand/react/Filter";
import { FilterIcon } from "@/components/icons";

/**
 * It only narrows what the server already sent, and the server sends only the spaces the person can open
 * (`readableSpace`).
 */

type SpaceAccessFilter = "all" | "edit" | "read";

export interface SpaceFilterState {
  open: boolean;
  text: string;
  access: SpaceAccessFilter;
}

export const NO_SPACE_FILTER: SpaceFilterState = { open: false, text: "", access: "all" };

const ACCESS_OPTIONS = [
  { value: "all", label: "All" },
  { value: "edit", label: "Can edit" },
  { value: "read", label: "Read only" },
] as const;

export function filterSpaces<T extends { name: string; canEdit: boolean }>(spaces: readonly T[], f: SpaceFilterState): T[] {
  if (!f.open) return [...spaces];
  const text = f.text.trim().toLowerCase();
  return spaces.filter((s) => (!text || s.name.toLowerCase().includes(text)) && (f.access === "all" || (f.access === "edit") === s.canEdit));
}

export function SpaceFilterButton({ state, onChange }: { state: SpaceFilterState; onChange: (next: SpaceFilterState) => void }) {
  const active = state.open && (state.text.trim() !== "" || state.access !== "all");
  return (
    <button
      type="button"
      className="fx-btn fx-btn-ghost fx-btn-xs"
      aria-label="Filter spaces"
      title="Filter spaces"
      aria-pressed={state.open}
      data-active={active || undefined}
      onClick={() => onChange(state.open ? NO_SPACE_FILTER : { ...state, open: true })}
    >
      <FilterIcon />
    </button>
  );
}

export function SpaceFilterPanel({ state, onChange, shown, total }: { state: SpaceFilterState; onChange: (next: SpaceFilterState) => void; shown: number; total: number }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state.open) input.current?.focus({ preventScroll: true });
  }, [state.open]);
  if (!state.open) return null;
  return (
    <div className="lib-space-filter" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onChange(NO_SPACE_FILTER))}>
      <input
        ref={input}
        type="search"
        className="fx-input fx-input-sm"
        placeholder="Filter spaces"
        aria-label="Filter spaces by name"
        value={state.text}
        onChange={(e) => onChange({ ...state, text: e.target.value })}
        autoComplete="off"
      />
      <Segmented label="Show spaces" size="sm" options={ACCESS_OPTIONS} value={state.access} onValueChange={(v) => onChange({ ...state, access: v as SpaceAccessFilter })} />
      <p className="fx-hint" aria-live="polite">
        {shown === 0 && !state.text.trim() && state.access !== "all"
          ? state.access === "read"
            ? "None: you can edit every space you can open."
            : "None: you can only read the spaces you can open."
          : shown === total
            ? `${total} ${total === 1 ? "space" : "spaces"}`
            : `${shown} of ${total} spaces`}
      </p>
    </div>
  );
}
