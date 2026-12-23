"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { SUBMIT_CHORD_ARIA, SubmitChordHint } from "@/packages/brand/react/submit-chord";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import type { Person, TeamRef } from "@/lib/ui/directory";
import { stagesOf } from "@/lib/ui/filter-facets";
import { Popover, PopoverContent } from "@/packages/brand/react/Popover";
import { Picker } from "@/components/ui/Picker";
import { personOptions } from "@/components/people/Who";
import { DatePicker } from "@/components/ui/DatePicker";
import { parseTimeOfDay } from "@/lib/core/fields/time-of-day";
import { zoneList } from "@/lib/core/fields/world-clock";
import { COUNTRIES, flagOf } from "@/lib/core/fields/countries";
import { CHIP_COLOURS, COLOUR_NAMES } from "@/lib/core/fields/colours";
import { readNumber, stripUnit } from "@/lib/core/fields/units";
import { currencyDigits } from "./format";
import dynamic from "next/dynamic";
import { useLabels } from "@/components/views/configure/labels-context";
const LabelEditor = dynamic(() => import("@/components/views/configure/LabelEditor").then((m) => m.LabelEditor), { ssr: false });

type Props = {
  field: FieldDef; value: unknown; defs: ObjectTypeDef; people: readonly Person[]; teams: readonly TeamRef[];
  onCommit: (value: unknown) => void; onCancel: () => void; autoFocus?: boolean;
  /** What a key typed on a table cell starts the edit with. */
  seed?: string;
};

/** The kinds whose editor is a floating picker rather than a box in the cell. */
const FLOATING = new Set<FieldDef["type"]>(["status", "select", "person", "team", "multi_select", "tags", "people", "date", "datetime", "date_range", "long_text", "location", "colour", "country", "world_clock"]);
export const floats = (f: FieldDef) => FLOATING.has(f.type);

/** In the top layer, so a 36px row never clips a picker. Escape or a press outside is a cancel. */
export function FloatingEditor({ anchorRef, label, onCancel, children }: { anchorRef: RefObject<HTMLElement | null>; label: string; onCancel: () => void; children: ReactNode }) {
  // Focus goes back to what opened the editor. The panel's own return goes to its anchor, which is often a box
  // that can't take focus.
  const opener = useRef<HTMLElement | null>(null);
  if (opener.current === null && typeof document !== "undefined") opener.current = document.activeElement as HTMLElement | null;
  useEffect(() => () => {
    const el = opener.current;
    requestAnimationFrame(() => { if (el?.isConnected && (!document.activeElement || document.activeElement === document.body)) el.focus(); });
  }, []);
  return (
    <Popover open anchorRef={anchorRef} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <PopoverContent aria-label={label} className="sx-float" side="bottom" align="start" sideOffset={4}>{children}</PopoverContent>
    </Popover>
  );
}

/**
 * Numbers as people type them: "1,250.50", "12,50", "£12", "15%", and for a duration
 * "90" (minutes), "1:30", "1h 30m" or "1.5h". NaN when it isn't a number.
 */
export function parseNumber(text: string, kind: FieldDef["type"]): number {
  const s = text.trim().toLowerCase();
  if (kind === "duration") {
    const hm = /^(\d+):(\d{1,2})$/.exec(s);
    if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
    const p = /^(?:(\d+(?:[.,]\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?|s)?)?)?$/.exec(s);
    if (p && (p[1] || p[2])) return Math.round(Number((p[1] ?? "0").replace(",", ".")) * 60 + Number(p[2] ?? 0));
  }
  return /[a-z]/.test(s) ? NaN : readNumber(s);
}

/**
 * `onCommit` emits the API value the field registry's `parse` accepts: a stage KEY for a status, integer minor
 * units for currency, minutes for a duration, YYYY-MM-DD for a date, null to clear.
 */
function keys(onEnter: () => void, onCancel: () => void, multiline = false) {
  return (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); }
    else if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); onEnter(); }
  };
}

function initialText(field: FieldDef, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (field.type === "currency") return String((value as number) / 10 ** currencyDigits(field.options.currency ?? "GBP"));
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

export function FieldEditor({ field, value, defs, people, teams, onCommit: commitOut, onCancel: cancelOut, autoFocus = true, seed }: Props) {
  const [text, setTextState] = useState(() => seed ?? initialText(field, value));
  const labels = useLabels();
  const [editLabels, setEditLabels] = useState(false);
  const labelled = !!labels && labels.defs.id === defs.id && (field.type === "status" || field.type === "select");
  const [invalid, setInvalid] = useState(false);
  // One answer per edit: Enter then the blur that follows the editor closing
  // must not save twice (the second would carry a stale version).
  const settled = useRef(false);
  const setText = (t: string) => { settled.current = false; setTextState(t); };
  const onCommit = (v: unknown) => { if (settled.current) return; settled.current = true; commitOut(v); };
  const onCancel = () => { if (settled.current) return; settled.current = true; cancelOut(); };
  const label = field.name;
  const initial = initialText(field, value);
  /**
   * Only a change is saved: the same text closes the box and writes nothing. An empty required value is refused
   * on Enter, and a click away from one keeps the old value.
   */
  const commitText = (parse: (s: string) => unknown, how: "enter" | "away" = "enter") => {
    const t = text.trim();
    if (t === initial.trim()) return onCancel();
    if (!t && field.required) return how === "away" ? onCancel() : setInvalid(true);
    onCommit(t === "" ? null : parse(t));
  };

  function labelProps() {
    if (!labelled) return {};
    return {
      createVerb: labels!.instant ? "Add" : "Propose",
      onCreate: (name: string) => {
        // The label is added first (one change set), then set here, by key (status) or by label (dropdown).
        void labels!.create(field, name).then((v) => (v ? commitOut(v) : cancelOut()));
      },
      onEditLabels: () => setEditLabels(true),
    };
  }

  switch (field.type) {
    case "text": case "email": case "phone": case "url":
      return <>
        <input className="fx-input fx-input-sm" aria-label={label} autoFocus={autoFocus} aria-invalid={invalid || undefined}
          type={field.type === "email" ? "email" : field.type === "phone" ? "tel" : field.type === "url" ? "url" : "text"}
          value={text} onChange={(e) => { setText(e.target.value); setInvalid(false); }} onKeyDown={keys(() => commitText((s) => s), onCancel)} onBlur={() => commitText((s) => s, "away")} />
        {invalid && <span role="alert" className="sx-inline-error">{`${label} can't be empty. Type one, or press Escape.`}</span>}
      </>;
    case "time": {
      const save = (away = false) => {
        if (text.trim() && !parseTimeOfDay(text)) return away ? onCancel() : setInvalid(true);
        commitText(parseTimeOfDay, away ? "away" : "enter");
      };
      return <>
        <input className="fx-input fx-input-sm" aria-label={label} autoFocus={autoFocus} aria-invalid={invalid || undefined}
          placeholder="09:30" value={text} onChange={(e) => { setText(e.target.value); setInvalid(false); }}
          onKeyDown={keys(() => save(), onCancel)} onBlur={() => save(true)} />
        {invalid && <span role="alert" className="sx-inline-error">Enter a time like 09:30 or 2 pm.</span>}
      </>;
    }
    case "country": case "colour": case "world_clock": {
      const options = field.type === "colour" ? CHIP_COLOURS.map((id) => ({ id, label: COLOUR_NAMES[id], colour: id }))
        : field.type === "country" ? COUNTRIES.map(({ code, name }) => ({ id: code, label: `${flagOf(code)} ${name} (${code})` }))
        : zoneList().map((id) => ({ id, label: id.replaceAll("_", " ") }));
      return <Picker label={label} options={options} value={value ? [String(value)] : []} clearable initialQuery={seed}
        onCommit={onCommit} onCancel={onCancel} />;
    }
    case "vote": {
      const me = people.find((p) => p.me)?.id;
      const votes = Array.isArray(value) ? value : [];
      const mine = votes.includes(me);
      return <button className="fx-btn fx-btn-sm" type="button" aria-pressed={mine} autoFocus={autoFocus} disabled={!me}
        onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }} onBlur={onCancel}
        onClick={() => onCommit(mine ? votes.filter((id) => id !== me) : [...votes, me])}>
        {mine ? "Remove vote" : "Vote"}
      </button>;
    }
    case "long_text":
      return <LongText label={label} initial={initial} start={text} autoFocus={autoFocus} onCommit={(t) => onCommit(t.trim() === "" ? null : t)} onCancel={onCancel} />;
    case "number": case "percent": case "rating": case "duration": case "currency": {
      // A text box, not the browser's spinner: it takes "1,250", "£12.50" or "1h 30m", and says so when it can't.
      const code = field.options.currency ?? "GBP";
      const out = (s: string): number | undefined => {
        const n = parseNumber(stripUnit(s, field.options.unit), field.type);
        if (Number.isNaN(n)) return undefined;
        return field.type === "currency" ? Math.round(n * 10 ** currencyDigits(code)) : n;
      };
      const unit = field.type === "currency" ? code : field.type === "percent" ? "%" : field.type === "duration" ? "min" : field.type === "rating" ? `of ${field.options.max ?? 5}` : field.options.unit?.text ?? null;
      const name = field.type === "duration" ? `${label} (minutes)` : field.type === "currency" ? `${label} (${code})` : label;
      const commitNum = () => {
        const t = text.trim();
        if (t === initial.trim()) return onCancel();
        if (!t) return onCommit(null);
        const v = out(t);
        if (v === undefined) return setInvalid(true);
        onCommit(v);
      };
      const example = field.type === "duration" ? "90, 1:30 or 1h 30m" : field.type === "currency" ? "1,250.50" : field.type === "percent" ? "15" : "1,250";
      return (
        <span className="sx-num-editor" data-invalid={invalid || undefined}>
          <input className="fx-input fx-input-sm" aria-label={name} aria-invalid={invalid || undefined} autoFocus={autoFocus} inputMode="decimal"
            value={text} onChange={(e) => { setText(e.target.value); setInvalid(false); }} onKeyDown={keys(commitNum, onCancel)}
            onBlur={() => { if (!text.trim() || out(text) !== undefined) commitNum(); else onCancel(); }} />
          {unit && <span className="sx-num-unit" aria-hidden="true">{unit}</span>}
          {invalid && <span role="alert" className="sx-inline-error">{`That isn't a number. Try ${example}, or press Escape.`}</span>}
        </span>
      );
    }
    case "status": {
      if (labelled && editLabels) return <LabelEditor field={field} api={labels!} onDone={() => setEditLabels(false)} />;
      const options = stagesOf(defs, field).map((st) => ({ id: st.key, label: st.label, colour: st.colour }));
      return <Picker label={label} layout="grid" options={options} value={value ? [value as string] : []} initialQuery={seed}
        onCommit={(v) => (v ? onCommit(v) : onCancel())} onCancel={onCancel} {...labelProps()} />;
    }
    case "select": case "person": case "team": {
      if (labelled && editLabels) return <LabelEditor field={field} api={labels!} onDone={() => setEditLabels(false)} />;
      const options = field.type === "select"
        ? (field.options.choices ?? []).filter((c) => !c.archived || c.id === value).map((c) => ({ id: c.id, label: c.label, colour: c.colour ?? null }))
        : field.type === "person" ? personOptions(people) : teams.map((t) => ({ id: t.id, label: t.name }));
      return <Picker label={label} layout={field.type === "select" ? "grid" : "list"} options={options} value={value ? [value as string] : []} clearable initialQuery={seed}
        onCommit={onCommit} onCancel={onCancel} {...(field.type === "select" ? labelProps() : {})} />;
    }
    case "multi_select": case "tags":
      return <Picker label={label} multiple options={(field.options.choices ?? []).filter((c) => !c.archived).map((c) => ({ id: c.id, label: c.label, colour: c.colour ?? null }))}
        value={(value as string[] | null) ?? []} onCommit={onCommit} onCancel={onCancel} initialQuery={seed} />;
    case "people":
      return <Picker label={label} multiple options={personOptions(people)}
        value={(value as string[] | null) ?? []} onCommit={onCommit} onCancel={onCancel} initialQuery={seed} />;
    case "checkbox":
      return <input type="checkbox" className="sx-check" aria-label={label} autoFocus={autoFocus} checked={value === true} onChange={(e) => onCommit(e.target.checked)} onKeyDown={keys(onCancel, onCancel)} />;
    case "date": return <DatePicker label={label} value={(value as string | null) ?? null} onCommit={onCommit} onCancel={onCancel} initialText={seed} />;
    case "datetime": return <DatePicker mode="datetime" label={label} value={(value as string | null) ?? null} onCommit={onCommit} onCancel={onCancel} initialText={seed} />;
    case "date_range": return <DatePicker mode="range" label={label} value={(value as { start: string; end: string } | null) ?? null} onCommit={onCommit} onCancel={onCancel} />;
    case "location": return <Location label={label} value={value as { address?: string | null; lat: number; lng: number } | null} onCommit={onCommit} onCancel={onCancel} />;
    default: return null;
  }
}

/** A press on Save or Cancel keeps focus in the box, so it isn't taken for a click away, which saves. */
function LongText({ label, initial, start, autoFocus, onCommit, onCancel }: {
  label: string; initial: string; autoFocus: boolean; onCommit: (text: string) => void; onCancel: () => void;
  /** What the box opens holding: the value, or the key a person typed on the cell to start the edit. */
  start: string;
}) {
  const [text, setText] = useState(start);
  const done = useRef(false);
  const typed = useRef(false);
  const latest = useRef({ text, onCommit });
  latest.current = { text, onCommit };
  const box = useRef<HTMLDivElement>(null);
  const save = () => {
    if (done.current) return;
    done.current = true;
    if (text.trim() === initial.trim()) onCancel(); else onCommit(text);
  };
  const cancel = () => { if (done.current) return; done.current = true; onCancel(); };
  // A floating box closed by a press outside unmounts before its field blurs: what was typed is saved here.
  useEffect(() => () => {
    if (done.current || !typed.current) return;
    const { text: t, onCommit: commit } = latest.current;
    if (t.trim() === initial.trim()) return;
    done.current = true;
    commit(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const hold = (e: MouseEvent) => e.preventDefault();
  return (
    <div ref={box} className="sx-long-editor" onBlur={(e) => { if (!box.current?.contains(e.relatedTarget as Node | null)) save(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); } }}>
      <textarea className="fx-textarea" aria-label={label} autoFocus={autoFocus} data-autofocus="" rows={5} value={text}
        onChange={(e) => { typed.current = true; setText(e.target.value); }}
        onFocus={(e) => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n); }}
        onKeyDown={keys(save, cancel, true)} />
      <div className="sx-inline-actions">
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onMouseDown={hold} onClick={cancel}>Cancel</button>
        <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" aria-keyshortcuts={SUBMIT_CHORD_ARIA} onMouseDown={hold} onClick={save}>
          Save<SubmitChordHint className="fx-kbd" />
        </button>
      </div>
    </div>
  );
}

function Location({ label, value, onCommit, onCancel }: { label: string; value: { address?: string | null; lat: number; lng: number } | null; onCommit: (v: unknown) => void; onCancel: () => void }) {
  const [address, setAddress] = useState(value?.address ?? "");
  const [lat, setLat] = useState(value ? String(value.lat) : "");
  const [lng, setLng] = useState(value ? String(value.lng) : "");
  const out = () => onCommit(lat && lng ? { address: address || null, lat: Number(lat), lng: Number(lng) } : null);
  const typed = useRef(false);
  const latest = useRef({ address, lat, lng, onCommit });
  latest.current = { address, lat, lng, onCommit };
  useEffect(() => () => {
    const v = latest.current;
    if (!typed.current || !v.lat || !v.lng || Number.isNaN(Number(v.lat)) || Number.isNaN(Number(v.lng))) return;
    if (value && v.address === (value.address ?? "") && Number(v.lat) === value.lat && Number(v.lng) === value.lng) return;
    v.onCommit({ address: v.address || null, lat: Number(v.lat), lng: Number(v.lng) });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const edit = (set: (s: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => { typed.current = true; set(e.target.value); };
  return (
    <div className="sx-location" onKeyDown={keys(out, onCancel)}>
      <label className="sx-field-label">Address<input className="fx-input fx-input-sm" aria-label={`${label} address`} autoFocus data-autofocus="" value={address} onChange={edit(setAddress)} /></label>
      <div className="wl-row">
        <label className="sx-field-label">Latitude<input className="fx-input fx-input-sm" aria-label={`${label} latitude`} inputMode="decimal" value={lat} onChange={edit(setLat)} /></label>
        <label className="sx-field-label">Longitude<input className="fx-input fx-input-sm" aria-label={`${label} longitude`} inputMode="decimal" value={lng} onChange={edit(setLng)} /></label>
      </div>
      <div className="sx-picker-foot">
        <span className="wl-spacer" />
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={onCancel}>Cancel</button>
        <button type="button" className="fx-btn fx-btn-primary fx-btn-xs" onClick={out}>Done</button>
      </div>
    </div>
  );
}
