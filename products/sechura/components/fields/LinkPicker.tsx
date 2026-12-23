"use client";

import { attempt } from "@/lib/ui/attempt";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Check, X } from "lucide-react";
import type { FieldDef, Id, RecordRow } from "@/lib/core/types";
import type { UiState } from "@/lib/ui/run";
import { isLinkCell, type LinkCell, type LinkChip } from "@/lib/ui/link-chips";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import { toast } from "@/packages/brand/react/Toaster";
import { ICON_SM } from "@/components/ui/icons";
import { ColourDot } from "./ColourDot";

/**
 * Readable records only: the server never sends another. Every add and remove is saved at once, and the board
 * row is replaced by the server's answer.
 */
export interface LinkApi {
  search: (input: { recordId: Id; field: string; q: string }) => Promise<UiState<LinkChip[]>>;
  list: (input: { recordId: Id; field: string }) => Promise<UiState<LinkCell>>;
  edit: (input: { recordId: Id; field: string; targetId: Id; add: boolean }) => Promise<UiState<RecordRow>>;
}

type Props = {
  field: FieldDef; recordId: Id; cell: unknown; api: LinkApi;
  onRow: (row: RecordRow) => void; onOpen?: (id: Id) => void; onClose: () => void;
};

export function LinkPicker({ field, recordId, cell, api, onRow, onOpen, onClose }: Props) {
  const listId = useId();
  const start = isLinkCell(cell) ? cell : { items: [], total: 0 };
  const [linked, setLinked] = useState<LinkChip[]>(start.items);
  const [complete, setComplete] = useState(start.items.length >= start.total);
  const [query, setQuery] = useState("");
  const q = useDebounced(query, 200);
  const [found, setFound] = useState<LinkChip[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const one = field.options.many === false;
  const asked = useRef(0);

  // A cell carries its first few chips: the whole readable list loads when there are more.
  useEffect(() => {
    if (complete) return;
    void attempt(api.list({ recordId, field: field.key })).then((r) => { if (r.ok && r.data) { setLinked(r.data.items); setComplete(true); } });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const n = ++asked.current;
    void attempt(api.search({ recordId, field: field.key, q })).then((r) => {
      if (n !== asked.current) return;
      setFailed(r.ok ? null : r.error ?? "");
      if (r.ok && r.data) { setFound(r.data); setActive(0); } else setFound([]);
    });
  }, [q, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  async function toggle(c: LinkChip) {
    if (busy) return;
    const add = !linked.some((l) => l.id === c.id);
    setBusy(true);
    const r = await attempt(api.edit({ recordId, field: field.key, targetId: c.id, add }));
    setBusy(false);
    if (!r.ok || !r.data) return void toast(r.error ?? "That link didn't change.", { tone: "danger" });
    onRow(r.data);
    setLinked((xs) => (add ? (one ? [c] : [...xs, c]) : xs.filter((x) => x.id !== c.id)));
    if (add && one) onClose();
  }

  const shown = found ?? [];
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, Math.max(0, shown.length - 1))); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === "Enter" && (e.target as HTMLElement).getAttribute("role") === "combobox") {
      e.preventDefault(); e.stopPropagation();
      const c = shown[active];
      if (c) void toggle(c);
    }
  }
  const optId = (i: number) => `${listId}-o${i}`;
  return (
    <div className="sx-picker sx-link-picker" onKeyDown={onKeyDown} aria-busy={busy || undefined}>
      {linked.length > 0 && (
        <ul className="sx-link-picker-linked" aria-label={`Linked ${field.name.toLowerCase()}`}>
          {linked.map((c) => (
            <li key={c.id}>
              <button type="button" className="sx-link-chip" title={`${c.boardName ? c.boardName + " · " : ""}${c.displayId} ${c.title}`} onClick={() => onOpen?.(c.id)} disabled={!onOpen}>
                {c.colour && <ColourDot colour={c.colour} />}<span>{c.title}</span>
              </button>
              <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Remove ${c.title}`} disabled={busy} onClick={() => void toggle(c)}>
                <X {...ICON_SM} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input className="sx-picker-search" role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
        aria-label={`Link ${field.name}`} aria-activedescendant={shown.length ? optId(active) : undefined} placeholder={`Search ${field.name.toLowerCase()} by name or ID`}
        autoFocus data-autofocus="" value={query} onChange={(e) => setQuery(e.target.value)} />
      {failed !== null && <LoadFailed what="The search" why={failed} onRetry={() => setTries((n) => n + 1)} />}
      <ul id={listId} role="listbox" aria-label={`${field.name} to link`} className="sx-picker-list" tabIndex={-1}>
        {shown.map((c, i) => {
          const on = linked.some((l) => l.id === c.id);
          return (
            <li key={c.id} id={optId(i)} role="option" aria-selected={on} data-active={i === active || undefined} className="sx-picker-option"
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => void toggle(c)}>
              {c.colour ? <ColourDot colour={c.colour} /> : <span className="wl-dot" aria-hidden="true" />}
              <span className="sx-picker-label">{c.title}</span>
              <span className="sx-picker-hint">{c.boardName && `${c.boardName} · `}{c.displayId}</span>
              {on && <Check {...ICON_SM} aria-hidden className="sx-picker-check" />}
            </li>
          );
        })}
        {failed === null && found !== null && !shown.length && <li className="sx-picker-none" role="presentation">{query.trim() ? `Nothing matches “${query.trim()}”` : "Nothing to link yet"}</li>}
        {found === null && <li className="sx-picker-none" role="presentation">Searching…</li>}
      </ul>
      <div className="sx-picker-foot">
        <span className="sx-picker-count">{one ? "Links to one record" : `${linked.length} linked`}</span>
        <span className="wl-spacer" />
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}
