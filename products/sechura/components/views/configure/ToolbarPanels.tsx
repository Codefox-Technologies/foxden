"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import type { SortSpec } from "@/lib/core/query/ast";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import type { Person } from "@/lib/ui/directory";
import { COUNTRIES, flagOf } from "@/lib/core/fields/countries";
import { zoneList } from "@/lib/core/fields/world-clock";
import { CHIP_COLOURS, COLOUR_NAMES } from "@/lib/core/fields/colours";
import { readNumber } from "@/lib/core/fields/units";
import { SORTABLE, stagesOf } from "@/lib/ui/filter-facets";
import { filterableFields, operatorsFor, takesValue, type Group, type Join, type Rule, type RuleSet } from "@/lib/ui/filter-rules";
import { operandFrom, operandKey } from "@/lib/ui/view-state";
import { Select } from "@/components/ui/Select";
import { DateSelect } from "@/components/ui/FormDateTime";
import type { PickOption } from "@/components/ui/Picker";
import { personOptions } from "@/components/people/Who";
import { ICON_SM } from "@/components/ui/icons";
import { currencyDigits } from "@/components/fields/format";
import { LinkTargetChooser } from "@/components/fields/LinkTargetChooser";
import { isLinkField } from "@/lib/ui/field-kinds";
import { attrLabels } from "@/lib/core/roles";

/**
 * Loaded when a panel first opens (Toolbar.tsx keeps only the triggers), so the board's first paint carries
 * none of this.
 */
const ME = { binding: "me" } as const;
const TODAY = { binding: "today" } as const;

function valueOptions(f: FieldDef, defs: ObjectTypeDef, people: readonly Person[], bindings = true): PickOption[] | null {
  switch (f.type) {
    case "status": return stagesOf(defs, f).map((s) => ({ id: s.key, label: s.label, colour: s.colour }));
    case "select": case "multi_select": case "tags": return (f.options.choices ?? []).filter((c) => !c.archived).map((c) => ({ id: c.id, label: c.label, colour: c.colour ?? null }));
    case "country": return COUNTRIES.map(({ code, name }) => ({ id: code, label: `${flagOf(code)} ${name}` }));
    case "colour": return CHIP_COLOURS.map((id) => ({ id, label: COLOUR_NAMES[id], colour: id }));
    case "world_clock": return zoneList().map((id) => ({ id, label: id.replaceAll("_", " ") }));
    case "changed_by": case "vote": case "person": case "people": return [...(bindings ? [{ id: "@me", label: "Me" }] : []), ...personOptions(people)];
    case "checkbox": return [{ id: "true", label: "Ticked" }, { id: "false", label: "Not ticked" }];
    default: return null;
  }
}

function RuleRow({ rule, defs, people, onChange, onRemove, board, bindings = true }: { rule: Rule; defs: ObjectTypeDef; people: readonly Person[]; onChange: (r: Rule, typing?: boolean) => void; onRemove: () => void; board?: string; bindings?: boolean }) {
  const fields = filterableFields(defs, { links: !!board });
  const col = fields.find((x) => x.key === rule.left);
  const ops = operatorsFor(col?.field ?? null);
  const opts = col?.field ? valueOptions(col.field, defs, people, bindings) : null;
  const shown = (v: unknown): string => {
    if (v && typeof v === "object" && "binding" in v) return v.binding === "me" ? "@me" : "today";
    if (col?.field?.type === "status") return stagesOf(defs, col.field).find((s) => s.id === v || s.key === v)?.key ?? String(v ?? "");
    // Money is held in minor units and typed in major ones (parse, below): show it as typed.
    if (col?.field?.type === "currency" && typeof v === "number") return String(v / 10 ** currencyDigits(col.field.options.currency ?? "GBP"));
    return v === null || v === undefined ? "" : String(v);
  };
  // Keep the exact text of an unfinished number only for the rule it belongs to.
  // Removing or moving a rule can put a different value in this same row.
  const [draft, setDraft] = useState<{ rule: Rule; text: string } | null>(null);
  const text = draft?.rule === rule ? draft.text : shown(rule.value);
  const parse = (t: string): unknown => {
    const f = col?.field;
    if (t === "") return null;
    if (f?.type === "checkbox") return t === "true";
    if (t === "@me") return ME;
    if (["number", "currency", "percent", "duration", "rating"].includes(f?.type ?? "")) {
      const n = readNumber(t);
      return Number.isFinite(n) ? (f?.type === "currency" ? Math.round(n * 10 ** currencyDigits(f.options.currency ?? "GBP")) : n) : null;
    }
    if ((f?.type === "date" || f?.type === "datetime") && t === "today") return TODAY;
    return t;
  };
  const linked = !!board && !!col?.field && isLinkField(col.field);
  function setText(text: string) {
    const next = { ...rule, value: parse(text) };
    setDraft({ rule: next, text });
    onChange(next, !dated);
  }
  const dated = col?.field?.type === "date" || col?.field?.type === "datetime";
  return (
    <div className="sx-rule" role="group" aria-label={`Rule: ${col?.label ?? "column"}`}>
      <Select label="Column" value={rule.left} options={fields.map((x) => ({ id: x.key, label: x.label }))}
        onChange={(k) => { const f = fields.find((x) => x.key === k)?.field ?? null; onChange({ kind: "rule", left: k, op: operatorsFor(f)[0]?.[0] ?? "eq", value: null }); }} />
      <Select label="Condition" value={rule.op} options={ops.map(([id, label]) => ({ id, label }))} onChange={(op) => onChange({ ...rule, op })} />
      {takesValue(rule.op) ? (
        linked ? (
          <LinkTargetChooser board={board!} field={col!.field!} value={typeof rule.value === "string" ? rule.value : null} onChange={(id) => onChange({ ...rule, value: id })} />
        ) : opts ? (
          <Select label="Value" value={shown(rule.value)} options={opts} placeholder="Choose"
            onChange={(v) => onChange({ ...rule, value: v === "@me" ? ME : col?.field?.type === "checkbox" ? v === "true" : v })} />
        ) : dated ? (
          <span className="sx-rule-date">
            <DateSelect label="Value" value={text === "today" ? "" : text} onChange={setText} />
            {bindings && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" aria-pressed={text === "today"} onClick={() => setText(text === "today" ? "" : "today")}>Today</button>}
          </span>
        ) : (
          <input className="fx-input fx-input-sm sx-rule-value" aria-label="Value" placeholder="Value" value={text} onChange={(e) => setText(e.target.value)} />
        )
      ) : <span className="sx-rule-value" />}
      <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label="Remove rule" onClick={onRemove}><X {...ICON_SM} aria-hidden /></button>
    </div>
  );
}

function JoinSwitch({ join, onChange, label }: { join: Join; onChange: (j: Join) => void; label: string }) {
  return (
    <span className="sx-join" role="radiogroup" aria-label={label}>
      <button type="button" role="radio" aria-checked={join === "all"} onClick={() => onChange("all")}>And</button>
      <button type="button" role="radio" aria-checked={join === "any"} onClick={() => onChange("any")}>Or</button>
    </span>
  );
}


/** `bindings` off (the portal's records rule): no "Me" and no "Today", which a portal rule refuses. */
export function FilterBody({ defs, people, set, update, title = "Show records where", board, bindings = true }: { defs: ObjectTypeDef; people: readonly Person[]; set: RuleSet; update: (s: RuleSet, typing?: boolean) => void; title?: string; board?: string; bindings?: boolean }) {
  const blank = (): Rule => ({ kind: "rule", left: "a.title", op: "contains", value: null });
  const items = set.items;
  const put = (i: number, it: Rule | Group | null, typing?: boolean) => update({ ...set, items: it ? items.map((x, j) => (j === i ? it : x)) : items.filter((_, j) => j !== i) }, typing);
  return (
    <>
        <p className="sx-panel-title">{title}</p>
        {set.rest.length > 0 && <p className="sx-panel-note">{set.rest.length} condition{set.rest.length === 1 ? "" : "s"} from the saved view or a link also apply{set.rest.length === 1 ? "s" : ""}.</p>}
        <div className="sx-rules">
          {items.map((it, i) => (
            <div key={i} className="sx-rule-line">
              <span className="sx-rule-join">{i === 0 ? "Where" : i === 1 ? <JoinSwitch join={set.join} label="Join the rules with" onChange={(join) => update({ ...set, join })} /> : set.join === "all" ? "and" : "or"}</span>
              {it.kind === "rule" ? (
                <RuleRow rule={it} defs={defs} people={people} board={board} bindings={bindings} onChange={(r, typing) => put(i, r, typing)} onRemove={() => put(i, null)} />
              ) : (
                <div className="sx-rule-group" role="group" aria-label="Rule group">
                  {it.rules.map((r, j) => (
                    <div key={j} className="sx-rule-line">
                      <span className="sx-rule-join">{j === 0 ? "" : j === 1 ? <JoinSwitch join={it.join} label="Join the group's rules with" onChange={(join) => put(i, { ...it, join })} /> : it.join === "all" ? "and" : "or"}</span>
                      <RuleRow rule={r} defs={defs} people={people} board={board} bindings={bindings} onChange={(nr, typing) => put(i, { ...it, rules: it.rules.map((x, k) => (k === j ? nr : x)) }, typing)}
                        onRemove={() => put(i, it.rules.length > 1 ? { ...it, rules: it.rules.filter((_, k) => k !== j) } : null)} />
                    </div>
                  ))}
                  <button type="button" className="sx-add-btn" onClick={() => put(i, { ...it, rules: [...it.rules, blank()] })}><Plus {...ICON_SM} aria-hidden />Add to group</button>
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="sx-panel-foot">
          <button type="button" className="sx-add-btn" onClick={() => update({ ...set, items: [...items, blank()] })}><Plus {...ICON_SM} aria-hidden />Add a rule</button>
          <button type="button" className="sx-add-btn" onClick={() => update({ ...set, items: [...items, { kind: "group", join: "any", rules: [blank()] }] })}><Plus {...ICON_SM} aria-hidden />Add a group</button>
          <span className="wl-spacer" />
          {(items.length > 0 || set.rest.length > 0) && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => update({ join: "all", items: [], rest: [] })}>Clear all</button>}
        </div>
    </>
  );
}

const ATTRS: Array<[string, string]> = [["a.title", "Title"], ["a.number", "ID"], ["a.created_at", "Created"], ["a.updated_at", "Updated"],
  ["a.created_by", "Created by"], ["a.updated_by", "Updated by"]];

export function SortBody({ defs, sort, onSort }: { defs: ObjectTypeDef; sort: SortSpec[]; onSort: (s: SortSpec[]) => void }) {
  const names = attrLabels(defs);
  const options = [...ATTRS.map(([id, label]): [string, string] => [id, id === "a.title" ? names.title : id === "a.number" ? names.number : label]), ...defs.fields.filter((f) => !f.archivedAt && SORTABLE.includes(f.type)).map((f): [string, string] => [`f.${f.key}`, f.name])].map(([id, label]) => ({ id, label }));
  const set = (i: number, s: SortSpec | null) => onSort(s ? sort.map((x, j) => (j === i ? s : x)) : sort.filter((_, j) => j !== i));
  return (
    <>
        <p className="sx-panel-title">Sort by</p>
        <div className="sx-rules">
          {sort.map((s, i) => (
            <div key={i} className="sx-rule-line">
              <span className="sx-rule-join">{i === 0 ? "First" : "Then"}</span>
              <div className="sx-rule">
                <Select label={`Sort level ${i + 1}`} value={operandKey(s.operand)} options={options} onChange={(k) => { const o = operandFrom(k); if (o) set(i, { ...s, operand: o }); }} />
                <span className="sx-join" role="radiogroup" aria-label={`Direction of level ${i + 1}`}>
                  <button type="button" role="radio" aria-checked={s.dir === "asc"} onClick={() => set(i, { ...s, dir: "asc" })}>Ascending</button>
                  <button type="button" role="radio" aria-checked={s.dir === "desc"} onClick={() => set(i, { ...s, dir: "desc" })}>Descending</button>
                </span>
                <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Remove sort level ${i + 1}`} onClick={() => set(i, null)}><X {...ICON_SM} aria-hidden /></button>
              </div>
            </div>
          ))}
        </div>
        <div className="sx-panel-foot">
          {sort.length < 5 && <button type="button" className="sx-add-btn" onClick={() => onSort([...sort, { operand: operandFrom(options.find((o) => !sort.some((s) => operandKey(s.operand) === o.id))?.id ?? "a.title")!, dir: "asc" }])}><Plus {...ICON_SM} aria-hidden />Add a sort</button>}
          <span className="wl-spacer" />
          {sort.length > 0 && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => onSort([])}>Clear</button>}
        </div>
    </>
  );
}
