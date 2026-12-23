"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { ArrowDownUp, ListFilter, UserRound } from "lucide-react";
import type { Condition, SortSpec } from "@/lib/core/query/ast";
import type { ObjectTypeDef } from "@/lib/core/types";
import type { Person } from "@/lib/ui/directory";
import { composeRules, countRules, filterableFields, operatorsFor, parseRules, splitPerson, withPerson, type RuleSet } from "@/lib/ui/filter-rules";
import { Face } from "@/components/people/Who";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import { LazyPopover } from "./Lazy";

// The panels' bodies load when one first opens: the board's first paint is budgeted.
const FilterBody = dynamic(() => import("./ToolbarPanels").then((m) => m.FilterBody), { ssr: false });
const SortBody = dynamic(() => import("./ToolbarPanels").then((m) => m.SortBody), { ssr: false });

/**
 * Written to the view state in the URL, the person's own until Save view. The server validates and runs the
 * Condition.
 */
export function FilterBuilder({ board, defs, people, filter, onFilter, seed }: { board?: string; defs: ObjectTypeDef; people: readonly Person[]; filter: Condition | null; onFilter: (c: Condition | null) => void; seed?: { key: string; n: number } | null }) {
  const [set, setSet] = useState<RuleSet>(() => parseRules(filter));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!seed) return;
    const f = filterableFields(defs, { links: !!board }).find((x) => x.key === `f.${seed.key}`);
    if (!f) return;
    setSet((s) => ({ ...s, items: [...s.items, { kind: "rule", left: f.key, op: operatorsFor(f.field)[0]?.[0] ?? "eq", value: null }] }));
    setOpen(true);
  }, [seed]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastFilter = useRef(filter);
  useEffect(() => {
    if (open || lastFilter.current === filter) return;
    lastFilter.current = filter;
    setSet(parseRules(filter));
  }, [filter, open]);
  // Keep edits in the builder immediately. Only the board query waits for typing
  // to settle, and closing the panel applies the last keystroke too.
  const [pending, setPending] = useState<RuleSet | null>(null);
  const settled = useDebounced(pending, 350);
  useEffect(() => {
    if (!pending || (open && pending !== settled)) return;
    setPending(null);
    onFilter(composeRules(pending));
  }, [open, pending, settled, onFilter]);
  const update = (next: RuleSet, typing = false) => {
    setSet(next);
    setPending(typing ? next : null);
    if (!typing) onFilter(composeRules(next));
  };
  const n = countRules(parseRules(filter));
  return (
    <LazyPopover open={open} onOpenChange={setOpen} className="fx-btn fx-btn-ghost fx-btn-sm" active={n > 0} align="end" panelClass="sx-filter-panel" panelLabel="Advanced filter"
      label={n ? `Advanced filter, ${n} rule${n === 1 ? "" : "s"}` : "Advanced filter"}
      trigger={<><ListFilter size={16} strokeWidth={1.75} aria-hidden />Advanced{n ? <span className="sx-count">{n}</span> : null}</>}>
        <FilterBody board={board} defs={defs} people={people} set={set} update={update} />
    </LazyPopover>
  );
}

export function PersonFilter({ defs, people, filter, onFilter }: { defs: ObjectTypeDef; people: readonly Person[]; filter: Condition | null; onFilter: (c: Condition | null) => void }) {
  const has = defs.fields.some((f) => !f.archivedAt && (f.type === "person" || f.type === "people"));
  const { person } = splitPerson(defs, filter);
  const [open, setOpen] = useState(false);
  if (!has) return null;
  const who = people.find((p) => p.id === person);
  return (
    <LazyPopover open={open} onOpenChange={setOpen} className="fx-btn fx-btn-ghost fx-btn-sm" active={!!who} panelClass="sx-person-panel" panelLabel="Show records assigned to"
      label={who ? `Person: ${who.name}` : "Person"}
      trigger={<>{who ? <Face name={who.name} agent={who.kind === "agent"} size="xs" /> : <UserRound size={16} strokeWidth={1.75} aria-hidden />}{who ? who.name.split(" ")[0] : "Person"}</>}>
        <p className="sx-panel-title">Assigned to</p>
        <div className="sx-person-row">
          {[...people.filter((p) => p.kind === "member"), ...people.filter((p) => p.kind === "agent")].map((p) => {
            const name = p.kind === "agent" ? `${p.name} (agent)` : p.name;
            return (
              <button key={p.id} type="button" className="sx-person-pick" aria-pressed={p.id === person} title={name} aria-label={name}
                onClick={() => { onFilter(withPerson(defs, filter, p.id === person ? null : p.id)); setOpen(false); }}>
                <Face name={p.name} agent={p.kind === "agent"} size="sm" />
              </button>
            );
          })}
        </div>
        {who && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => { onFilter(withPerson(defs, filter, null)); setOpen(false); }}>Show everyone's</button>}
    </LazyPopover>
  );
}


export function SortPanel({ defs, sort, onSort }: { defs: ObjectTypeDef; sort: SortSpec[]; onSort: (s: SortSpec[]) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <LazyPopover open={open} onOpenChange={setOpen} className="fx-btn fx-btn-ghost fx-btn-sm" active={sort.length > 0} align="end" panelClass="sx-filter-panel" panelLabel="Sort"
      label={sort.length ? `Sort, ${sort.length} level${sort.length === 1 ? "" : "s"}` : "Sort"}
      trigger={<><ArrowDownUp size={16} strokeWidth={1.75} aria-hidden />Sort{sort.length ? <span className="sx-count">{sort.length}</span> : null}</>}>
        <SortBody defs={defs} sort={sort} onSort={onSort} />
    </LazyPopover>
  );
}
