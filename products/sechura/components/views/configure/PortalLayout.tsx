"use client";

import { Loading, SkeletonText } from "@/packages/brand/react/Skeleton";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Eye, EyeOff, GripVertical, RotateCcw } from "lucide-react";
import { Segmented } from "@/packages/brand/react/Filter";
import { EmptyState } from "@/packages/brand/react/feedback";
import { useSortable } from "@/components/dnd/sortable";
import { Select } from "@/components/ui/Select";
import { ICON_SM } from "@/components/ui/icons";
import { kindLabel } from "@/lib/ui/board-builder";
import { isLinkType, stageOf, type PortalFieldMeta } from "@/lib/portal/format";
import {
  countOf, DEFAULT_WORDS, headingOf, PORTAL_SECTIONS, resolveLayout,
  type PortalSection, type PortalWordKey, type ProjectedLayout, type StoredLayout,
} from "@/lib/portal/layout";
import type { PortalPreview, PortalSettingsView } from "@/lib/ui/portal-settings";
import { portalPreviewAction } from "@/app/(work)/configure-actions";
import { Cell } from "./PortalPreview";
import { kindIcon } from "./kinds";

/**
 * Each change is one `layout` part of `set_board_portal`. The preview draws one account's real rows from the
 * portal's copy with the layout on screen, so it shows a change before it is saved or approved.
 */

type Part = keyof StoredLayout;
export type OnLayout = (part: Part, value: unknown, next: StoredLayout | null, summary: string) => void;

const WORD_LABELS: Record<PortalWordKey, string> = {
  item: "One item is a", items: "More than one", details: "Details section", conversation: "Conversation section", activity: "Activity section",
};
const SECTION_NAMES = (words: Record<PortalWordKey, string>): Record<PortalSection, string> => ({
  details: words.details, links: "Linked records", conversation: words.conversation,
});
const DEFAULT = "__default";

function metasOf(s: PortalSettingsView): PortalFieldMeta[] {
  return s.options.filter((f) => s.fields.includes(f.key)).map((f, i) => ({
    id: f.key, key: f.key, name: s.layout?.labels?.[f.key] ?? f.name, type: f.type, position: i,
    // A status field always has stages; the layout only asks whether it has any.
    display: f.type === "status" ? { stages: [{ id: "", key: "", label: "", colour: "grey", category: "open" }] } : {},
  }));
}

function withPart(cur: StoredLayout | null, part: Part, value: unknown): StoredLayout | null {
  const next: StoredLayout = { ...(cur ?? {}) };
  if (value === null || value === undefined) delete next[part];
  else (next as Record<string, unknown>)[part] = value;
  return Object.keys(next).length ? next : null;
}

export function PortalLayout({ s, boardKey, boardName, onLayout }: {
  s: PortalSettingsView; boardKey: string; boardName: string; onLayout: OnLayout;
}) {
  const metas = useMemo(() => metasOf(s), [s]);
  const resolved = useMemo(() => resolveLayout(metas, s.layout as ProjectedLayout | null), [metas, s.layout]);
  const values = metas.filter((f) => !isLinkType(f.type));
  const statuses = values.filter((f) => f.type === "status");
  const nameOf = (key: string) => s.options.find((f) => f.key === key)?.name ?? key;
  const set = (part: Part, value: unknown, summary: string) => onLayout(part, value, withPart(s.layout, part, value), summary);
  const keys = (fs: PortalFieldMeta[]) => fs.map((f) => f.key);

  if (!metas.length) return <p className="sx-panel-note">Show clients some fields first: then lay out where each one goes.</p>;
  const firstStatus = values.find((f) => f.type === "status");
  // With no choice here, clients see the type's main status once one is chosen and shown to them.
  const roleStatus = s.mainStatus ? values.find((f) => f.key === s.mainStatus) : undefined;
  return (
    <div className="sx-portal-layout">
      <div className="sx-portal-layout-controls">
      <fieldset className="sx-portal-group">
        <legend className="sx-perm-legend">Names clients see</legend>
        <p className="sx-panel-note">Your own names stay yours: clients see these instead.</p>
        <Word label="Board name" value={s.layout?.name ?? ""} placeholder={boardName} max={120}
          onCommit={(v) => set("name", v, v ? `Clients see the board as ${v}` : "Clients see the board's own name")} />
        <div className="sx-portal-words">
          {(["item", "items"] as const).map((k) => (
            <Word key={k} label={WORD_LABELS[k]} value={s.layout?.words?.[k] ?? ""} placeholder={DEFAULT_WORDS[k]} max={40}
              onCommit={(v) => set("words", wordsWith(s.layout?.words, k, v), "Changed the board's words for clients")} />
          ))}
        </div>
        <ul className="sx-cols-list" aria-label="Field names clients see">
          {metas.map((f) => (
            <li key={f.key} className="sx-portal-label-row">
              <span className="sx-cols-kind" aria-hidden="true">{(() => { const I = kindIcon(f.type); return <I {...ICON_SM} />; })()}</span>
              <span className="sx-cols-label" title={nameOf(f.key)}>{nameOf(f.key)}</span>
              <Word label={`${nameOf(f.key)} as clients see it`} hideLabel value={s.layout?.labels?.[f.key] ?? ""} placeholder="Same name" max={80}
                onCommit={(v) => set("labels", labelsWith(s.layout?.labels, f.key, v), v ? `Clients see ${nameOf(f.key)} as ${v}` : `Clients see ${nameOf(f.key)} by its own name`)} />
            </li>
          ))}
        </ul>
      </fieldset>

      <fieldset className="sx-portal-group">
        <legend className="sx-perm-legend">Status</legend>
        {statuses.length ? (
          <>
            <div className="sx-field-label">Main status
              <Select label="Main status" value={s.layout?.status ?? DEFAULT}
                options={[{ id: DEFAULT, label: roleStatus ? `${roleStatus.name} (the main status)` : `${firstStatus?.name ?? "The first"} (the first shown)` }, ...statuses.map((f) => ({ id: f.key, label: f.name }))]}
                onChange={(v) => set("status", v === DEFAULT ? null : v, "Changed the main status clients see")} />
            </div>
            <p className="sx-panel-note">Each record's chip, the stage filter and the progress on clients&apos; Home.</p>
            <div className="sx-field-label">Board view
              <Select label="Board view" value={s.layout?.kanban ?? DEFAULT}
                options={[{ id: DEFAULT, label: "By the main status" }, ...statuses.map((f) => ({ id: f.key, label: `By ${f.name}` })), { id: "off", label: "Off: the list only" }]}
                onChange={(v) => set("kanban", v === DEFAULT ? null : v, v === "off" ? "Clients see the list only" : "Changed what the board view shows")} />
            </div>
          </>
        ) : <p className="sx-panel-note">Show clients a status field to give them a board view and a stage filter.</p>}
      </fieldset>

      <fieldset className="sx-portal-group">
        <legend className="sx-perm-legend">Where each field goes</legend>
        <FieldOrder title="List columns" kind="list" all={values} chosen={keys(resolved.list)} subset custom={!!s.layout?.list} nameOf={nameOf}
          onSet={(v) => set("list", v, "Changed the columns clients see")} />
        <FieldOrder title="Cards" hint="The phone list and the board view" kind="cards" all={values} chosen={keys(resolved.cards)} subset custom={!!s.layout?.cards} nameOf={nameOf}
          onSet={(v) => set("cards", v, "Changed what clients' cards show")} />
        <FieldOrder title="Record page" hint="The order of a record's details" kind="details" all={values.filter((f) => f !== resolved.status)} chosen={keys(resolved.details)}
          custom={!!s.layout?.details} nameOf={nameOf} onSet={(v) => set("details", v, "Changed the order of a record's details")} />
        <FieldOrder title="As a linked record" hint="Where one of these records shows on another record's page" kind="linked" all={values}
          chosen={resolved.linked ? keys(resolved.linked) : keys(values.slice(0, 3))} subset custom={!!s.layout?.linked} nameOf={nameOf}
          onSet={(v) => set("linked", v, "Changed what a linked record shows")} />
      </fieldset>

      <fieldset className="sx-portal-group">
        <legend className="sx-perm-legend">Record page</legend>
        <SectionOrder order={resolved.sections} names={SECTION_NAMES(resolved.words)} custom={!!s.layout?.sections}
          onSet={(v) => set("sections", v, "Changed the order of a record's sections")} />
        <div className="sx-portal-words">
          {(["details", "conversation", "activity"] as const).map((k) => (
            <Word key={k} label={WORD_LABELS[k]} value={s.layout?.words?.[k] ?? ""} placeholder={DEFAULT_WORDS[k]} max={40}
              onCommit={(v) => set("words", wordsWith(s.layout?.words, k, v), "Changed the board's words for clients")} />
          ))}
        </div>
      </fieldset>

      </div>
      <aside className="sx-portal-layout-preview">
        {s.accounts?.length ? <LivePreview s={s} boardKey={boardKey} boardName={boardName} accounts={s.accounts} />
          : <p className="sx-panel-note">{s.accounts ? "Add a client account to preview what its contacts see." : "A live preview needs someone who can see client accounts."}</p>}
      </aside>
    </div>
  );
}

const wordsWith = (cur: StoredLayout["words"], k: PortalWordKey, v: string | null) => {
  const next = { ...(cur ?? {}) } as Record<string, string>;
  if (v) next[k] = v; else delete next[k];
  return Object.keys(next).length ? next : null;
};
const labelsWith = (cur: StoredLayout["labels"], k: string, v: string | null) => {
  const next = { ...(cur ?? {}) };
  if (v) next[k] = v; else delete next[k];
  return Object.keys(next).length ? next : null;
};

/** Sent when the field is left or Enter is pressed; blank goes back to the default. */
function Word({ label, value, placeholder, max, onCommit, hideLabel = false }: {
  label: string; value: string; placeholder?: string; max: number; onCommit: (v: string | null) => void; hideLabel?: boolean;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => { const v = text.trim(); if (v !== value) onCommit(v || null); };
  const input = (
    <input className="fx-input fx-input-sm" value={text} maxLength={max} placeholder={placeholder} aria-label={hideLabel ? label : undefined}
      onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } else if (e.key === "Escape" && text !== value) { e.stopPropagation(); setText(value); } }} />
  );
  return hideLabel ? input : <label className="sx-field-label">{label}{input}</label>;
}

function FieldOrder({ title, hint, kind, all, chosen, subset = false, custom, nameOf, onSet }: {
  title: string; hint?: string; kind: string; all: PortalFieldMeta[]; chosen: string[]; subset?: boolean; custom: boolean;
  nameOf: (key: string) => string; onSet: (keys: string[] | null) => void;
}) {
  const rest = all.filter((f) => !chosen.includes(f.key));
  const move = (key: string, to: number) => {
    const next = chosen.filter((k) => k !== key);
    next.splice(Math.max(0, Math.min(next.length, to)), 0, key);
    if (next.join() !== chosen.join()) onSet(next);
  };
  const sort = useSortable({ kind: `sx-portal-${kind}`, ids: chosen, axis: "vertical", onMove: (key, to) => move(key, to) });
  const keys = (e: KeyboardEvent, key: string) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    move(key, chosen.indexOf(key) + (e.key === "ArrowUp" ? -1 : 1));
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-portal-grip="${kind}:${key}"]`)?.focus());
  };
  const where = title.toLowerCase();
  return (
    <div className="sx-portal-order">
      <div className="sx-portal-order-head">
        <span className="sx-portal-order-title">{title}{hint && <small>{hint}</small>}</span>
        {custom && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => onSet(null)}><RotateCcw {...ICON_SM} aria-hidden />Default</button>}
      </div>
      <ul className="sx-cols-list" ref={sort.listRef} data-sorting={sort.sorting || undefined} aria-label={title}>
        {chosen.map((key) => {
          const f = all.find((x) => x.key === key);
          if (!f) return null;
          const I = kindIcon(f.type);
          return (
            <li key={key} className="sx-cols-row" {...sort.item(key)}>
              <button ref={sort.handle(key)} type="button" className="sx-cols-grip" data-portal-grip={`${kind}:${key}`} aria-label={`Move ${nameOf(key)} in ${where}`}
                title="Drag, or use the arrow keys" onKeyDown={(e) => keys(e, key)}><GripVertical {...ICON_SM} aria-hidden /></button>
              <span className="sx-cols-kind" aria-hidden="true"><I {...ICON_SM} /></span>
              <span className="sx-cols-name"><span className="sx-cols-label">{f.name}</span><span className="sx-cols-type">{kindLabel(f.type)}</span></span>
              {subset ? (
                <button type="button" className="sx-cols-eye" aria-pressed="true" aria-label={`Take ${nameOf(key)} out of ${where}`}
                  onClick={() => onSet(chosen.filter((k) => k !== key))}><Eye {...ICON_SM} aria-hidden /></button>
              ) : <span className="sx-cols-eye" aria-hidden="true" />}
              <span aria-hidden="true" />
            </li>
          );
        })}
        {subset && rest.map((f) => {
          const I = kindIcon(f.type);
          return (
            <li key={f.key} className="sx-cols-row" data-hidden="">
              <span className="sx-cols-grip" aria-hidden="true" />
              <span className="sx-cols-kind" aria-hidden="true"><I {...ICON_SM} /></span>
              <span className="sx-cols-name"><span className="sx-cols-label">{f.name}</span><span className="sx-cols-type">{kindLabel(f.type)}</span></span>
              <button type="button" className="sx-cols-eye" aria-pressed="false" aria-label={`Add ${nameOf(f.key)} to ${where}`}
                onClick={() => onSet([...chosen, f.key])}><EyeOff {...ICON_SM} aria-hidden /></button>
              <span aria-hidden="true" />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SectionOrder({ order, names, custom, onSet }: { order: PortalSection[]; names: Record<PortalSection, string>; custom: boolean; onSet: (v: PortalSection[] | null) => void }) {
  const move = (key: string, to: number) => {
    const next = order.filter((k) => k !== key);
    next.splice(Math.max(0, Math.min(next.length, to)), 0, key as PortalSection);
    if (next.join() !== order.join()) onSet(next.join() === PORTAL_SECTIONS.join() ? null : next);
  };
  const sort = useSortable({ kind: "sx-portal-sections", ids: order, axis: "vertical", onMove: (key, to) => move(key, to) });
  return (
    <div className="sx-portal-order">
      <div className="sx-portal-order-head">
        <span className="sx-portal-order-title">Sections<small>Top to bottom</small></span>
        {custom && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => onSet(null)}><RotateCcw {...ICON_SM} aria-hidden />Default</button>}
      </div>
      <ul className="sx-cols-list" ref={sort.listRef} data-sorting={sort.sorting || undefined} aria-label="Sections">
        {order.map((key) => (
          <li key={key} className="sx-cols-row" {...sort.item(key)}>
            <button ref={sort.handle(key)} type="button" className="sx-cols-grip" data-portal-grip={`sections:${key}`} aria-label={`Move ${names[key]}`}
              title="Drag, or use the arrow keys"
              onKeyDown={(e) => {
                if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                e.preventDefault();
                move(key, order.indexOf(key) + (e.key === "ArrowUp" ? -1 : 1));
                requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-portal-grip="sections:${key}"]`)?.focus());
              }}><GripVertical {...ICON_SM} aria-hidden /></button>
            <span className="sx-cols-kind" data-attr="" aria-hidden="true" />
            <span className="sx-cols-name"><span className="sx-cols-label">{names[key]}</span></span>
            <span className="sx-cols-eye" aria-hidden="true" />
            <span aria-hidden="true" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The portal's own copy, narrowed to what this person can see. */
function LivePreview({ s, boardKey, boardName, accounts }: { s: PortalSettingsView; boardKey: string; boardName: string; accounts: Array<{ id: string; name: string }> }) {
  const [account, setAccount] = useState(accounts[0]!.id);
  const [data, setData] = useState<PortalPreview | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [mode, setMode] = useState<"list" | "board" | "record">("list");
  useEffect(() => {
    let live = true;
    void attempt(portalPreviewAction({ board: boardKey, account })).then((r) => {
      if (!live) return;
      setData(r.ok && r.data ? r.data : null);
      setUnread(r.ok && r.data ? null : r.error ?? "The preview can't be read.");
    });
    return () => { live = false; };
  }, [boardKey, account, tries]);

  // The saved copy's fields, named and laid out as the drawer now says (keys to the copy's ids).
  const shown = data?.shown ? data : null;
  const idOf = new Map((shown?.fields ?? []).map((f) => [f.key, f.id]));
  const fields: PortalFieldMeta[] = (shown?.fields ?? []).map((f) => ({ ...f, name: s.layout?.labels?.[f.key] ?? s.options.find((o) => o.key === f.key)?.name ?? f.name }));
  const ids = (k?: string[]) => k?.flatMap((x) => (idOf.get(x) ? [idOf.get(x)!] : []));
  const l = s.layout;
  const layout = resolveLayout(fields, l ? {
    list: ids(l.list), cards: ids(l.cards), linked: ids(l.linked), details: ids(l.details),
    status: l.status ? idOf.get(l.status) : undefined, kanban: l.kanban === "off" ? "off" : l.kanban ? idOf.get(l.kanban) : undefined,
    sections: l.sections, words: l.words,
  } : null);
  const name = l?.name ?? boardName;
  const rows = shown?.rows.slice(0, 6) ?? [];
  const first = shown?.rows[0];
  return (
    <section className="sx-portal-group sx-portal-live" aria-label="Live preview">
      <div className="sx-portal-order-head">
        <span className="sx-perm-legend">Live preview</span>
        <div className="sx-preview-pick"><Select label="Preview as" value={account} options={accounts.map((a) => ({ id: a.id, label: a.name }))} onChange={setAccount} /></div>
      </div>
      <Segmented size="sm" label="Preview" value={mode} onValueChange={(v) => setMode(v as typeof mode)}
        options={[{ value: "list", label: "List" }, ...(layout.kanban ? [{ value: "board", label: "Board" }] : []), { value: "record", label: "Record" }]} />
      <div className="sx-preview-frame" aria-live="polite">
        <div className="sx-preview-body">
          {unread ? <LoadFailed onRetry={() => { setUnread(null); setTries((n) => n + 1); }}>{unread}</LoadFailed>
            : !data ? <Loading label="Loading the preview"><SkeletonText lines={4} /></Loading>
            : !shown ? <EmptyState bare headingLevel={3} title={`${data.account} doesn't see this board yet`} hint="Pick another account, or let some records through above." />
            : mode === "record" && first ? (
              <div className="sx-preview-record">
                <h3 className="sx-preview-title">{first.title}</h3>
                {layout.status && <Cell field={layout.status} value={first.values[layout.status.id]} />}
                {layout.sections.map((k) => k === "details" ? (
                  <div key={k} className="sx-preview-sec"><b>{layout.words.details}</b>
                    <dl className="sx-preview-facts">{layout.details.map((f) => <div key={f.id}><dt>{f.name}</dt><dd><Cell field={f} value={first.values[f.id]} /></dd></div>)}</dl>
                  </div>
                ) : k === "links" ? (
                  fields.some((f) => isLinkType(f.type)) ? <div key={k} className="sx-preview-sec"><b>{fields.filter((f) => isLinkType(f.type)).map((f) => f.name).join(", ")}</b></div> : null
                ) : <div key={k} className="sx-preview-sec"><b>{layout.words.conversation}</b></div>)}
              </div>
            ) : (
              <>
                <div className="sx-preview-head">
                  <h3 className="sx-preview-title">{name}</h3>
                  <p className="sx-panel-note">{countOf(shown.count, layout.words)} shared with {shown.account}.</p>
                </div>
                {mode === "board" && layout.kanban ? (
                  <div className="sx-preview-lanes">
                    {(layout.kanban.display.stages ?? []).filter((st) => !st.archived).map((st) => (
                      <div key={st.id} className="sx-preview-lane">
                        <b>{st.label}</b>
                        {rows.filter((r) => stageOf(layout.kanban!, r.values[layout.kanban!.id])?.id === st.id).map((r) => (
                          <div key={r.id} className="sx-preview-card"><span>{r.title}</span>
                            {layout.kanbanCards.map((f) => <span key={f.id}><Cell field={f} value={r.values[f.id]} /></span>)}</div>
                        ))}
                      </div>
                    ))}
                  </div>
                ) : rows.length > 0 && (
                  <div className="sx-preview-table-wrap">
                    <table className="sx-preview-table">
                      <thead><tr><th scope="col">{headingOf(layout.words.item)}</th>{layout.list.map((f) => <th key={f.id} scope="col">{f.name}</th>)}</tr></thead>
                      <tbody>{rows.map((r) => (
                        <tr key={r.id}>
                          <td><span className="sx-preview-item"><b>{r.title}</b><span className="wl-cell-id">{r.displayId}</span></span></td>
                          {layout.list.map((f) => <td key={f.id}><Cell field={f} value={r.values[f.id]} /></td>)}
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
              </>
            )}
        </div>
      </div>
      <p className="sx-preview-note">As it will look once saved. The rows are {data?.account ?? "the account"}&apos;s, and only what you can see yourself.</p>
    </section>
  );
}
