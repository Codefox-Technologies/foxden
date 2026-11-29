"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FIELD_TYPES, type FieldType, type FormDefinition } from "@codefoxai/pampas-core";
import { Dialog, DialogContent, DialogTitle } from "@/packages/brand/react/Dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import { insertField } from "@/lib/builder/commands";
import type { Command, Selection } from "@/lib/builder/types";
import { FIELD_ICONS, FIELD_NAMES, newId, targetPageId } from "./Palette";

export function QuickInsert({
  open,
  onOpenChange,
  definition,
  selection,
  dispatch,
  select,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  definition: FormDefinition;
  selection: Selection;
  dispatch: (command: Command | null) => void;
  select: (selection: Selection) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  // The suite matcher: a word start outranks a mid-word hit, so "sc" puts
  // Opinion **sc**ale first, and a typo in a longer name is forgiven.
  const results = useMemo(
    () => rankFuzzy(query, FIELD_TYPES, (type) => [FIELD_NAMES[type], type]),
    [query],
  );

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  useEffect(() => {
    setActive((current) => Math.min(current, Math.max(results.length - 1, 0)));
  }, [results.length]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>("[data-quick-insert-active]")
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function insert(type: FieldType) {
    const pageId = targetPageId(definition, selection);
    const index = definition.fields.filter((field) => field.pageId === pageId).length;
    const fieldId = newId();
    dispatch(insertField(type, pageId, index, fieldId));
    select({ kind: "field", fieldId });
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Opened from the keyboard (⌘K or / in the builder) many times a session: no
          open or close animation, the same call the suite palette makes. */}
      <DialogContent size="sm" className="transition-none backdrop:transition-none">
        <DialogTitle>Add a field</DialogTitle>
        <Input
          autoFocus
          value={query}
          placeholder="Search field types…"
          aria-label="Search field types"
          aria-controls="quick-insert-results"
          className="mt-3"
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((current) => (current + 1) % Math.max(results.length, 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((current) => (current - 1 + results.length) % Math.max(results.length, 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              const type = results[active];
              if (type) insert(type);
            }
          }}
        />
        <div
          ref={listRef}
          id="quick-insert-results"
          role="listbox"
          aria-label="Field types"
          className="mt-2 max-h-72 overflow-y-auto overscroll-contain"
        >
          {results.map((type, index) => {
            const Icon = FIELD_ICONS[type];
            return (
              <button
                key={type}
                type="button"
                role="option"
                aria-selected={index === active}
                data-quick-insert-active={index === active ? "" : undefined}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm text-fg",
                  index === active ? "bg-accent-soft" : "hover:bg-[var(--fx-hover)]",
                )}
                onMouseEnter={() => setActive(index)}
                onClick={() => insert(type)}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
                {FIELD_NAMES[type]}
              </button>
            );
          })}
          {results.length === 0 ? (
            <p className="px-2 py-3 text-sm text-muted">No field type matches “{query}”.</p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
