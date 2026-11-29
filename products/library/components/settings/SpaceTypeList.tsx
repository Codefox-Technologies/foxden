"use client";

import Link from "next/link";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { SortableList } from "@/packages/brand/react/SortableList";
import { withArticle } from "@/components/shell/rail-sections";
import { toast } from "@/packages/brand/react/Toaster";
import { reorderSpaceTypesAction } from "@/app/(app)/settings/space-types/actions";
import { orToast } from "./saved";

export interface SpaceTypeRow {
  /** The type's key. */
  id: string;
  /** Its plural, which names the row. */
  label: string;
  singular: string;
  mark: ReactNode;
  spaces: string;
  sidebar: string;
  link: string | null;
}

/**
 * Settings, Space types: the company's kinds of space in the order the sidebar shows them (the suite's
 * `SortableList`: drag a row by its grip, press its up or down button, or hold Alt and an arrow key). A move is saved
 * at once and said in a toast; a refusal puts the list back as it was. Each row opens its type.
 */
export function SpaceTypeList({ types }: { types: SpaceTypeRow[] }) {
  const [rows, setRows] = useState(types);
  const [pending, start] = useTransition();
  const saved = types.map((t) => t.id).join();
  // What the server holds, whenever it answers anew.
  useEffect(() => setRows(types), [saved]);
  const reorder = (next: SpaceTypeRow[]) => {
    const before = rows;
    setRows(next);
    start(() =>
      orToast("Could not save the order.", async () => {
        const result = await reorderSpaceTypesAction(next.map((t) => t.id));
        if (result.error) throw new Error(result.error);
        if (result.notice) toast(result.notice, { tone: "success" });
      }, () => setRows(before)),
    );
  };
  return (
    <SortableList
      label="Space types, in the sidebar's order"
      items={rows}
      onReorder={reorder}
      aria-busy={pending || undefined}
      renderItem={(t) => (
        <span className="lib-type-row">
          {t.mark}
          <span className="lib-type-row-name">
            <Link href={`/settings/space-types/${t.id}`}>{t.label}</Link>
            <span className="fx-hint">One is {withArticle(t.singular)}</span>
          </span>
          <span className="lib-type-row-facts fx-hint">
            <span>{t.spaces}</span>
            <span>{t.sidebar}</span>
            {t.link && <span>Linked to a {t.link}</span>}
          </span>
        </span>
      )}
    />
  );
}
