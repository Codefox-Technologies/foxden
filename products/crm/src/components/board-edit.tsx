"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { GripVertical, Pencil } from "lucide-react";
import { IconButton, buttonClass } from "@brand/react/controls";
import { EditBar } from "@/components/edit-mode";
import { useSortable } from "@/components/sortable";
import { cx } from "@/components/ui";
import { BOARD_FIELDS_PARAM, BOARD_TOTAL_PARAM, parseBoardFields } from "@/modules/boards/card-fields";

type Option = { key: string; label: string };

/**
 * A board's Edit (Corwin: "Card fields in the board's Edit mode, and a
 * total under each column"), in the Overview's grammar: Edit, the bar with
 * Cancel and Done, and what to change under it. Which fields a card shows,
 * in order, and which money or number column is added up under each column.
 * Both are the board's address (`fields`, `total`), so the view tabs' Update
 * view keeps them for the person, or for everyone when an admin shares the
 * view, and `save_view { board }` sets the same.
 */
export function BoardEdit({ fields, totals = [], defaultCount = 4 }: { fields: readonly Option[]; totals?: readonly Option[]; defaultCount?: number }) {
  const search = useSearchParams();
  const path = usePathname();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const chosen = parseBoardFields(search.get(BOARD_FIELDS_PARAM));
  const start = () => {
    const on = chosen ?? fields.slice(0, defaultCount).map((f) => f.key);
    return {
      on,
      order: [...on.flatMap((k) => fields.filter((f) => f.key === k)), ...fields.filter((f) => !on.includes(f.key))],
      total: search.get(BOARD_TOTAL_PARAM) ?? "",
    };
  };
  const [draft, setDraft] = useState(start);
  const sortable = useSortable({ items: draft.order, keyOf: (f) => f.key, labelOf: (f) => f.label, onChange: (order) => setDraft((d) => ({ ...d, order })) });

  const go = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(search.toString());
    for (const [key, value] of Object.entries(change)) {
      if (value === null || value === "") next.delete(key);
      else next.set(key, value);
    }
    router.push(`${path}?${next.toString()}`, { scroll: false });
  };
  const done = () => {
    setEditing(false);
    go({
      // ponytail: "-" is a card with no fields at all; an empty `fields` would read as the list's own.
      [BOARD_FIELDS_PARAM]: draft.order.filter((f) => draft.on.includes(f.key)).map((f) => f.key).join(",") || "-",
      [BOARD_TOTAL_PARAM]: draft.total || null,
    });
  };

  if (!editing) {
    return (
      <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })} data-board-edit="" onClick={() => { setDraft(start()); setEditing(true); }}>
        <Pencil className="size-4" aria-hidden />
        Edit
      </button>
    );
  }
  return (
    <div className="basis-full space-y-2" data-board-editing="">
      <EditBar what="this board's cards" onCancel={() => setEditing(false)} onDone={done}>
        {chosen || search.get(BOARD_TOTAL_PARAM) ? (
          <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => { setEditing(false); go({ [BOARD_FIELDS_PARAM]: null, [BOARD_TOTAL_PARAM]: null }); }}>
            Back to the list&apos;s own
          </button>
        ) : null}
      </EditBar>
      <div className="grid gap-3 rounded-xl border border-border bg-card p-3 sm:grid-cols-2">
        <section aria-labelledby="card-fields-head">
          <h3 id="card-fields-head" className="text-sm font-semibold">Card fields</h3>
          <p className="mb-1.5 text-xs text-muted-foreground">Tick what each card shows. Drag to put them in order.</p>
          <ol className="max-h-72 overflow-y-auto" data-card-fields="">
            {sortable.items.map((f) => {
              const on = draft.on.includes(f.key);
              return (
                <li key={f.key} {...sortable.item(f.key)} className="flex items-center gap-1.5 rounded-md px-1 py-0.5 data-dragging:bg-accent-50">
                  <IconButton type="button" aria-label={`Drag ${f.label}`} className="size-7 shrink-0 cursor-grab touch-none text-muted-foreground" {...sortable.grip(f.key)}>
                    <GripVertical aria-hidden className="size-4" />
                  </IconButton>
                  <label className={cx("flex min-w-0 flex-1 items-center gap-2 text-sm", !on && "text-muted-foreground")}>
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--fx-accent-fill)]"
                      checked={on}
                      onChange={() => setDraft((d) => ({ ...d, on: on ? d.on.filter((k) => k !== f.key) : [...d.on, f.key] }))}
                    />
                    <span className="truncate">{f.label}</span>
                  </label>
                </li>
              );
            })}
          </ol>
          {sortable.announcer}
        </section>
        {totals.length ? (
          <section aria-labelledby="board-total-head">
            <h3 id="board-total-head" className="text-sm font-semibold">Total under each column</h3>
            <p className="mb-1.5 text-xs text-muted-foreground">Each column already counts its cards. Add up one of these as well.</p>
            <div role="radiogroup" aria-labelledby="board-total-head" className="space-y-0.5">
              {[{ key: "", label: "Only the count" }, ...totals].map((t) => (
                <label key={t.key || "count"} className="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-secondary">
                  <input type="radio" name="board-total" className="size-4 accent-[var(--fx-accent-fill)]" checked={draft.total === t.key} onChange={() => setDraft((d) => ({ ...d, total: t.key }))} />
                  {t.label}
                </label>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
