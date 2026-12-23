"use client";

import { attempt } from "@/lib/ui/attempt";
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUpToLine, CheckCircle2, Clock, Eye, EyeOff, GripVertical, ListTree, Plus, RotateCcw, Trash2, X } from "lucide-react";
import type { FieldDef, Id } from "@/lib/core/types";
import type { RecordCardData } from "@/lib/ui/record-card";
import { useSortable } from "@/components/dnd/sortable";
import { ICON_SM } from "@/components/ui/icons";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import { configureBoardAction, undoConfigAction } from "@/app/(work)/configure-actions";
import {
  CARD_HEADER_MAX, CARD_SECTIONS_MAX, CARD_TABS, HEADING, addSection, addToHeader, bodyTokens, cardFields, compactLayout, fieldListOf, freshSectionName, layoutOf,
  moveInBody, moveInHeader, moveTab, removeFromHeader, removeSection, renameSection, setHidden, setTabShown,
  type CardBlock, type CardFields, type CardItem, type CardLayout, type CardTab, type ResolvedCard,
} from "@/lib/core/card/layout";
import { FieldIcon } from "./field-icons";
import { kindLabel } from "@/lib/ui/board-builder";

/**
 * Nothing is saved until Save, as one `update_board` change set. Only the parts the person changed are
 * written; the rest keep following the default.
 */

export const TAB_WORDS: Record<CardTab, string> = { updates: "Updates", files: "Files", activity: "Activity" };
export const BLOCK_WORDS: Record<CardBlock, string> = { "@subitems": "Sub-items", "@time": "Time" };
const itemName = (i: CardItem) => (i.kind === "field" ? i.field.name : BLOCK_WORDS[i.key]);

export function useCardLayout(data: RecordCardData, onSaved?: () => void) {
  const [layout, setLayout] = useState<CardLayout | null>(data.layout ?? null);
  useEffect(() => { setLayout(data.layout ?? null); }, [data.layout]);
  // undefined: not customising; null: the default card (after "Reset to default").
  const [draft, setDraft] = useState<CardLayout | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  // What a save just did, said on the card with its Undo: the drawer is a modal dialog, so a toast's
  // button outside it can't be pressed while the card is open.
  const [saved, setSaved] = useState<{ text: string; undo?: { revision: number; before: CardLayout | null } } | null>(null);
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(null), 15_000);
    return () => clearTimeout(t);
  }, [saved]);
  const customising = draft !== undefined;
  const same = (a: CardLayout | null | undefined, b: CardLayout | null | undefined) => JSON.stringify(compactLayout(a)) === JSON.stringify(compactLayout(b));
  const board = data.board;

  async function undo(revision: number, before: CardLayout | null) {
    setSaved(null);
    const res = await attempt(undoConfigAction({ revision }));
    if (!res.ok || !res.data) return void toast(res.error ?? "That couldn't be undone.", { tone: "danger", duration: 9_000 });
    if (res.data.status === "applied") { setLayout(before); onSaved?.(); setSaved({ text: "Undone: the card is laid out as it was." }); }
    else setSaved({ text: "The undo was sent for approval." });
  }

  async function save() {
    if (draft === undefined) return;
    if (same(draft, layout)) return void setDraft(undefined);
    const card = compactLayout(draft);
    const summary = card ? "Customise the item card" : "Put the item card back to its default";
    setSaving(true);
    const res = await attempt(configureBoardAction({ board: board.key, summary, operations: [{ op: "update_board", key: board.key, set: { card } }] }));
    setSaving(false);
    if (!res.ok || !res.data) return void toast(res.error ?? "That change didn't go through.", { tone: "danger", duration: 9_000 });
    const d = res.data;
    if (d.status === "applied") {
      setSaved({ text: card ? `Card customised for every item on ${board.name}.` : `The card of ${board.name} is back to its default.`, undo: { revision: d.revision, before: layout } });
      setLayout(card);
      setDraft(undefined);
      onSaved?.();
    } else if (d.status === "proposed") {
      setDraft(undefined);
      const owner = d.needs.replace(/^The owner/, "the owner").replace(/^A manager/, "a manager");
      setSaved({ text: `Proposal sent. ${d.why ? `${d.why} ` : ""}The card will change once ${owner} approves it.` });
    } else toast("That change didn't go through.", { tone: "danger" });
  }

  const change = saved?.undo;
  return {
    layout: customising ? draft : layout, stored: layout, customising, draft: draft ?? null, saving, dirty: customising && !same(draft, layout),
    setDraft: (l: CardLayout | null) => setDraft(l), start: () => { setSaved(null); setDraft(layout); }, cancel: () => setDraft(undefined), reset: () => setDraft(null), save,
    saved, undoSaved: change ? () => void undo(change.revision, change.before) : undefined, dismissSaved: () => setSaved(null),
  };
}

/** Focuses a grip once React has drawn its row in the new place (moving a node drops its focus). */
function refocus(id: string) {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-cz-grip="${CSS.escape(id)}"]`)?.focus());
}
/** Arrow keys on a grip: one step along its list (left and up go back, right and down go on). */
function step(e: KeyboardEvent, at: number, go: (to: number) => void) {
  const d = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
  if (!d) return;
  e.preventDefault();
  go(at + d);
}

export function CustomiseBar({ boardName, instant, dirty, saving, canReset, onSave, onCancel, onReset }: {
  boardName: string; instant: boolean; dirty: boolean; saving: boolean; canReset: boolean; onSave: () => void; onCancel: () => void; onReset: () => void;
}) {
  return (
    <div className="sx-cz-bar" role="region" aria-label="Customise the card">
      <p className="sx-cz-bar-text">
        <strong>Customise the card</strong>
        <span>{instant ? `For every item on ${boardName}.` : `For every item on ${boardName}, once the board's owner approves it.`}</span>
      </p>
      <span className="wl-spacer" />
      {canReset && <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={saving} onClick={onReset}><RotateCcw {...ICON_SM} aria-hidden />Reset to default</button>}
      <button type="button" className="fx-btn fx-btn-sm" disabled={saving} onClick={onCancel}>Cancel</button>
      <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" disabled={!dirty || saving} onClick={onSave}>
        {saving ? (instant ? "Saving…" : "Sending…") : instant ? "Save" : "Propose"}
      </button>
    </div>
  );
}

export function SavedStrip({ text, onUndo, onDismiss }: { text: string; onUndo?: () => void; onDismiss: () => void }) {
  return (
    <div className="sx-cz-done" role="status">
      <CheckCircle2 {...ICON_SM} aria-hidden className="sx-cz-done-mark" />
      <span>{text}</span>
      <span className="wl-spacer" />
      {onUndo && <button type="button" className="fx-btn fx-btn-xs" onClick={onUndo}>Undo</button>}
      <button type="button" className="sx-icon-btn-xs sx-cz-tool" aria-label="Dismiss" onClick={onDismiss}><X {...ICON_SM} aria-hidden /></button>
    </div>
  );
}

/** `fields` comes with the type's settings, so the default header follows its roles. */
type Edit = { card: ResolvedCard; fields: CardFields; draft: CardLayout | null; setDraft: (l: CardLayout | null) => void };
/** On a narrow card (a phone) the facts and the tabs are lists down the card, not along it. */
type Along = { narrow?: boolean };

export function HeaderEditor({ card, fields, draft, setDraft, renderFact, narrow = false }: Edit & Along & { renderFact: (f: FieldDef) => ReactNode }) {
  const ids = card.header.map((f) => f.key);
  const go = (key: string, to: number) => { setDraft(moveInHeader(draft, fields, key, to)); refocus(`h:${key}`); };
  const sort = useSortable({ kind: "sx-cz-head", ids, axis: narrow ? "vertical" : "horizontal", onMove: (key, to) => setDraft(moveInHeader(draft, fields, key, to)) });
  const addable = cardFields(fieldListOf(fields)).filter((f) => !ids.includes(f.key));
  return (
    <div className="sx-cz-head" role="group" aria-label="At the top of the card">
      {narrow && <p className="sx-cz-caption" aria-hidden>At the top</p>}
      {ids.length ? (
        <ul ref={sort.listRef} className="sx-cz-facts" data-narrow={narrow || undefined} data-sorting={sort.sorting || undefined}>
          {card.header.map((f, i) => (
            <li key={f.key} className="sx-cz-fact" data-field={f.key} {...sort.item(f.key)}>
              <button ref={sort.handle(f.key)} type="button" className="sx-cz-grip" data-cz-grip={`h:${f.key}`} aria-label={`Move ${f.name}`}
                aria-describedby="sx-cz-help-row" title="Drag, or use the arrow keys" onKeyDown={(e) => step(e, i, (to) => go(f.key, to))}>
                <GripVertical {...ICON_SM} aria-hidden />
              </button>
              <div className="sx-cz-fact-body" inert>{renderFact(f)}</div>
              <button type="button" className="sx-icon-btn-xs sx-cz-tool" aria-label={`Take ${f.name} off the top`} title="Take off the top"
                onClick={() => setDraft(removeFromHeader(draft, fields, f.key))}><X {...ICON_SM} aria-hidden /></button>
            </li>
          ))}
        </ul>
      ) : <p className="sx-cz-empty">Nothing at the top. Add a field, or pin one from the list.</p>}
      {addable.length > 0 && ids.length < CARD_HEADER_MAX && (
        <Menu>
          <MenuTrigger className="fx-btn fx-btn-sm fx-btn-ghost sx-cz-add"><Plus {...ICON_SM} aria-hidden />Add to top</MenuTrigger>
          <MenuContent align="start">
            {addable.map((f) => <MenuItem key={f.key} onSelect={() => setDraft(addToHeader(draft, fields, f.key))}><FieldIcon type={f.type} />{f.name}</MenuItem>)}
          </MenuContent>
        </Menu>
      )}
      <p id="sx-cz-help-row" className="fx-sr-only">Press an arrow key to move it.</p>
    </div>
  );
}

/** One tab always stays. */
export function TabsEditor({ card, fields, draft, setDraft, narrow = false }: Edit & Along) {
  const shown = card.tabs;
  const off = CARD_TABS.filter((t) => !shown.includes(t));
  const go = (t: CardTab, to: number) => { setDraft(moveTab(draft, fields, t, to)); refocus(`t:${t}`); };
  const sort = useSortable({ kind: "sx-cz-tabs", ids: shown, axis: narrow ? "vertical" : "horizontal", onMove: (t, to) => setDraft(moveTab(draft, fields, t as CardTab, to)) });
  return (
    <div className="sx-cz-tabs" role="group" aria-label="Tabs">
      {narrow && <p className="sx-cz-caption" aria-hidden>Tabs</p>}
      <ul ref={sort.listRef} className="sx-cz-tablist" data-narrow={narrow || undefined} data-sorting={sort.sorting || undefined}>
        {shown.map((t, i) => (
          <li key={t} className="sx-cz-tab" data-tab={t} {...sort.item(t)}>
            <button ref={sort.handle(t)} type="button" className="sx-cz-grip" data-cz-grip={`t:${t}`} aria-label={`Move the ${TAB_WORDS[t]} tab`}
              aria-describedby="sx-cz-help-row" title="Drag, or use the arrow keys" onKeyDown={(e) => step(e, i, (to) => go(t, to))}>
              <GripVertical {...ICON_SM} aria-hidden />
            </button>
            <span className="sx-cz-tab-name">{TAB_WORDS[t]}</span>
            {i === 0 && <span className="sx-cz-first">Opens first</span>}
            <button type="button" className="sx-icon-btn-xs sx-cz-tool" aria-pressed="true" aria-label={`Hide the ${TAB_WORDS[t]} tab`}
              title={shown.length === 1 ? "The card keeps one tab" : "Hide this tab"} disabled={shown.length === 1}
              onClick={() => setDraft(setTabShown(draft, fields, t, false))}><Eye {...ICON_SM} aria-hidden /></button>
          </li>
        ))}
      </ul>
      {off.map((t) => (
        <button key={t} type="button" className="fx-btn fx-btn-sm fx-btn-ghost sx-cz-tab-off" aria-pressed="false" aria-label={`Show the ${TAB_WORDS[t]} tab`}
          onClick={() => setDraft(setTabShown(draft, fields, t, true))}><EyeOff {...ICON_SM} aria-hidden />{TAB_WORDS[t]}</button>
      ))}
    </div>
  );
}

export function BodyEditor({ card, fields, draft, setDraft, notes, recordId, narrow = false }: Edit & Along & {
  /** Why a block shows nothing on this item (the board has no time column, the item no sub-items), shown under its name. */
  notes: Partial<Record<CardBlock, string>>;
  recordId: Id;
}) {
  const sections = layoutOf(card).sections;
  const tokens = bodyTokens(sections);
  const items = new Map<string, CardItem>(card.sections.flatMap((s) => s.items.map((i) => [i.key, i] as const)));
  const go = (token: string, to: number) => { setDraft(moveInBody(draft, fields, token, to)); refocus(`b:${token}`); };
  const sort = useSortable({ kind: "sx-cz-body", ids: tokens, axis: "vertical", onMove: (token, to) => setDraft(moveInBody(draft, fields, token, to)) });
  const atTop = card.header.length >= CARD_HEADER_MAX;
  const grip = (token: string, label: string, i: number) => (
    <button ref={sort.handle(token)} type="button" className="sx-cz-grip" data-cz-grip={`b:${token}`} aria-label={`Move ${label}`}
      aria-describedby="sx-cz-help-row" title="Drag, or use the arrow keys" onKeyDown={(e) => step(e, i, (to) => go(token, to))}>
      <GripVertical {...ICON_SM} aria-hidden />
    </button>
  );
  const row = (item: CardItem, token: string, i: number) => {
    const name = itemName(item);
    return (
      <li key={token} className="sx-cz-row" data-item={item.key} {...sort.item(token)}>
        {grip(token, name, i)}
        <span className="sx-cz-icon" aria-hidden>{item.kind === "field" ? <FieldIcon type={item.field.type} /> : item.key === "@time" ? <Clock {...ICON_SM} /> : <ListTree {...ICON_SM} />}</span>
        <span className="sx-cz-name">
          <span className="sx-cz-label">{name}</span>
          <span className="sx-cz-kind">{item.kind === "field" ? kindLabel(item.field.type) : notes[item.key] ?? "Block"}</span>
        </span>
        {item.kind === "field" && (
          <button type="button" className="sx-icon-btn-xs sx-cz-tool" aria-label={`Show ${name} at the top`} title={atTop ? `The top holds ${CARD_HEADER_MAX} at most` : "Show at the top"}
            disabled={atTop} onClick={() => setDraft(addToHeader(draft, fields, item.key))}><ArrowUpToLine {...ICON_SM} aria-hidden /></button>
        )}
        <button type="button" className="sx-icon-btn-xs sx-cz-tool" aria-pressed="true" aria-label={`Hide ${name}`} title="Hide from the card"
          onClick={() => setDraft(setHidden(draft, fields, item.key, true))}><Eye {...ICON_SM} aria-hidden /></button>
      </li>
    );
  };
  return (
    <div className="sx-cz-body" role="group" aria-label="Fields on the card">
      {narrow && <p className="sx-cz-caption" aria-hidden>Fields</p>}
      <ul ref={sort.listRef} className="sx-cz-list" data-sorting={sort.sorting || undefined}>
        {tokens.map((token, i) => {
          if (token.startsWith(HEADING)) {
            const name = token.slice(HEADING.length);
            return (
              <li key={token} className="sx-cz-heading" {...sort.item(token)}>
                {grip(token, `the ${name} section`, i)}
                <SectionName key={`${recordId}:${name}`} name={name} taken={sections.flatMap((s) => (s.name && s.name !== name ? [s.name] : []))}
                  onRename={(to) => setDraft(renameSection(draft, fields, name, to))} />
                <button type="button" className="sx-icon-btn-xs sx-cz-tool" aria-label={`Remove the ${name} section`} title="Remove the section (its fields stay)"
                  onClick={() => setDraft(removeSection(draft, fields, name))}><Trash2 {...ICON_SM} aria-hidden /></button>
              </li>
            );
          }
          const item = items.get(token);
          return item ? row(item, token, i) : null;
        })}
      </ul>
      {sections.length < CARD_SECTIONS_MAX && (
        <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost sx-cz-add" onClick={() => setDraft(addSection(draft, fields, freshSectionName(draft, fields)))}>
          <Plus {...ICON_SM} aria-hidden />Add a section
        </button>
      )}
      {card.hidden.length > 0 && (
        <section className="sx-cz-hidden" aria-label="Hidden from the card">
          <h3 className="sx-rec-h">Hidden from the card</h3>
          <ul className="sx-cz-list">
            {card.hidden.map((item) => (
              <li key={item.key} className="sx-cz-row" data-item={item.key} data-hidden="">
                <span className="sx-cz-grip" aria-hidden />
                <span className="sx-cz-icon" aria-hidden>{item.kind === "field" ? <FieldIcon type={item.field.type} /> : item.key === "@time" ? <Clock {...ICON_SM} /> : <ListTree {...ICON_SM} />}</span>
                <span className="sx-cz-name"><span className="sx-cz-label">{itemName(item)}</span></span>
                <button type="button" className="sx-icon-btn-xs sx-cz-tool" aria-pressed="false" aria-label={`Show ${itemName(item)}`} title="Show on the card"
                  onClick={() => setDraft(setHidden(draft, fields, item.key, false))}><EyeOff {...ICON_SM} aria-hidden /></button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** A name another section has is refused. */
function SectionName({ name, taken, onRename }: { name: string; taken: string[]; onRename: (to: string) => void }) {
  const [text, setText] = useState(name);
  const done = () => {
    const to = text.trim();
    if (!to || to === name) return setText(name);
    if (taken.some((t) => t.trim().toLowerCase() === to.toLowerCase())) { setText(name); return void toast(`Another section is called ${to}.`, { tone: "danger" }); }
    onRename(to);
  };
  return (
    <input className="fx-input fx-input-sm sx-cz-section-name" aria-label="Section name" value={text} maxLength={60}
      onChange={(e) => setText(e.target.value)} onBlur={done}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setText(name); }
      }} />
  );
}
