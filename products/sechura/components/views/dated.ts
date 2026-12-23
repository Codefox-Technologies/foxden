"use client";

import { useEffect, useRef, useState } from "react";
import type { Id } from "@/lib/core/types";
import { movedItem, type DatedFields } from "@/lib/ui/dated-model";
import type { RowResult } from "@/lib/ui/record-actions";
import type { DatedItem } from "@/lib/ui/view-data";
import { toast } from "@/packages/brand/react/Toaster";

export type MoveDates = (recordId: Id, expectedVersion: number, set: Record<string, unknown>) => Promise<RowResult>;

/** A refused move snaps back with the command's own message. */
export function useDatedItems(initial: DatedItem[], fields: DatedFields, move: MoveDates) {
  const [items, setItems] = useState(initial);
  useEffect(() => { setItems(initial); }, [initial]);
  const current = useRef(items);
  current.current = items;

  async function moveTo(id: Id, values: Record<string, unknown>): Promise<boolean> {
    const before = current.current.find((i) => i.id === id);
    if (!before) return false;
    const after = movedItem(fields, before, values);
    setItems((xs) => xs.map((i) => (i.id === id ? after : i)));
    const res = await move(id, before.version, values);
    if (!res.ok || !res.data) {
      setItems((xs) => xs.map((i) => (i.id === id ? before : i)));
      if (res.error !== "") toast(res.error ?? "That move wasn't saved.", { tone: "danger" });
      return false;
    }
    // Its dates stay as drawn: a second move may already be on its way.
    setItems((xs) => xs.map((i) => (i.id === id ? { ...i, version: res.data!.version } : i)));
    return true;
  }
  return { items, setItems, moveTo };
}
