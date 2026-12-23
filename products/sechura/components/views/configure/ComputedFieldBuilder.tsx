"use client";

import { useRef, useState } from "react";
import {
  AGG_LABELS, checkFormula, computedFieldOp, fieldKey, sourceChoices, sourceTypeOf,
  type Agg, type BuilderInput, type BuilderKind, type CatalogueType,
} from "@/lib/ui/computed-builder";
import { useConfigure } from "./useConfigure";
import { VIEW_ATTR_COLUMNS } from "@/lib/core/views/types";
import { Alert } from "@/packages/brand/react/Notice";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Select } from "@/packages/brand/react/controls";

const KINDS: Array<[BuilderKind, string, string]> = [
  ["formula", "Formula", "Calculated from this record's own fields"],
  ["lookup", "Lookup", "A field read from the linked record(s)"],
  ["rollup", "Rollup", "A count, total, average or extreme over linked records, sub-records or time"],
];

export function ComputedFieldBuilder({ types, typeKey, onAdded }: { types: CatalogueType[]; typeKey: string; onAdded: (key: string) => void }) {
  const { change, instant } = useConfigure();
  const [pending, setPending] = useState(false);
  const [kind, setKind] = useState<BuilderKind>("formula");
  const [name, setName] = useState("");
  const [formula, setFormula] = useState("");
  const [via, setVia] = useState("");
  const [childType, setChildType] = useState("");
  const [sourceType, setSourceType] = useState("");
  const [sourceField, setSourceField] = useState("");
  const [agg, setAgg] = useState<Agg>("count");
  const formulaRef = useRef<HTMLTextAreaElement>(null);

  const type = types.find((t) => t.key === typeKey)!;
  const key = fieldKey(name || "calculated", [...type.fields.map((f) => f.key), ...VIEW_ATTR_COLUMNS]);
  const links = type.fields.filter((f) => f.type === "link" && (f.target || f.targets?.length));
  const vias: Array<[string, string]> = [
    ...links.map((f): [string, string] => [f.key, `${f.name} (link)`]),
    ...(kind === "rollup" && type.children.length ? [["children", "Sub-records"] as [string, string]] : []),
    ...(kind === "rollup" ? [["self", "Time logged on this record"] as [string, string]] : []),
  ];
  const viaNow = vias.some(([v]) => v === via) ? via : vias[0]?.[0] ?? "";
  const childNow = type.children.includes(childType) ? childType : type.children[0] ?? "";
  const targets = links.find((f) => f.key === viaNow)?.targets;
  const selected = targets?.includes(sourceType) ? sourceType : undefined;
  const source = sourceTypeOf(types, type, { via: viaNow, childType: childNow, sourceType: selected });
  const sources = viaNow === "self" || (targets && !selected) ? [] : sourceChoices(kind, agg, source);
  const sourceNow = sources.some(([v]) => v === sourceField) ? sourceField : sources[0]?.[0] ?? "";
  const check = kind === "formula" && formula.trim() ? checkFormula(formula, type, key) : null;
  const input: BuilderInput = { objectType: typeKey, kind, key, name, formula, via: viaNow, childType: childNow, sourceType: selected, sourceField: sourceNow, agg };
  const ready = name.trim() !== "" && (kind === "formula" ? check?.ok === true : (!targets || !!selected) && viaNow !== "" && (kind === "rollup" && (viaNow === "self" || agg === "count") || sourceNow !== ""));
  const why = ready ? undefined : !name.trim() ? "Name the column first." : kind === "formula" ? (check ? "Fix the formula first." : "Write the formula first.") : "Pick what it reads first.";

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    const out = await change([computedFieldOp(input)], { summary: `Added column ${name.trim()}` });
    setPending(false);
    if (out.status !== "error") onAdded(key);
  }

  function insert(token: string) {
    const el = formulaRef.current;
    const at = el ? el.selectionStart : formula.length;
    const next = `${formula.slice(0, at)}{${token}}${formula.slice(el ? el.selectionEnd : at)}`;
    setFormula(next);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + token.length + 2, at + token.length + 2); });
  }

  return (
    <form onSubmit={save} className="wl-form" aria-label="New calculated column">
      <fieldset className="wl-form-set"><legend>Kind</legend>
        {KINDS.map(([k, label, hint]) => (
          <label key={k} className="wl-row"><input type="radio" name="kind" value={k} checked={kind === k} onChange={() => { setKind(k); setSourceField(""); }} />{label} <small className="wl-muted">{hint}</small></label>
        ))}
      </fieldset>
      <Field label="Name"><Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="e.g. Total with VAT" /></Field>

      {kind === "formula" && <>
        <label className="wl-form-q">Formula
          <textarea ref={formulaRef} className="fx-input" rows={3} maxLength={2000} value={formula} onChange={(e) => setFormula(e.target.value)}
            style={{ fontFamily: "var(--sx-font-mono)" }} placeholder="{estimate} * 1.2" />
        </label>
        <div role="group" aria-label="Insert a field" className="wl-row" style={{ flexWrap: "wrap", gap: 4 }}>
          {[{ key: "title", name: "Title" }, { key: "number", name: "Number" }, ...type.fields.filter((f) => f.ftype)].map((f) => (
            <button key={f.key} type="button" className="fx-btn fx-btn-sm" onClick={() => insert(f.key)}>{f.name}</button>
          ))}
        </div>
        <p><small>Functions: IF, AND, OR, NOT, ROUND, ABS, MIN, MAX, CONCAT, LEN, UPPER, LOWER, DAYS, ISBLANK, BLANK. Operators: + − * / &amp; = != &lt; &lt;= &gt; &gt;=. A percentage counts as its number: 20% is 20, so divide by 100. A comparison with an empty field is false, even !=; use ISBLANK to test for one.</small></p>
        {check && (check.ok
          ? <p role="status">Gives a {check.resultType}.</p>
          : <p role="alert">{check.message}</p>)}
      </>}

      {kind !== "formula" && (vias.length === 0
        ? <Alert tone="info" role="note" live="off">{type.name} has no link field to read across. Add a link field first.</Alert>
        : <>
          <Field label="Read across">
<Select value={viaNow} onChange={(e) => { setVia(e.target.value); setSourceType(""); setSourceField(""); }}>
              {vias.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
</Field>
          {targets && (
            <Field label="Source record type">
<Select value={selected ?? ""} onChange={(e) => { setSourceType(e.target.value); setSourceField(""); }}>
                <option value="">Choose a record type</option>
                {targets.map((k) => <option key={k} value={k}>{types.find((t) => t.key === k)?.name ?? k}</option>)}
              </Select>
</Field>
          )}
          {viaNow === "children" && (
            <Field label="Sub-record type">
<Select value={childNow} onChange={(e) => { setChildType(e.target.value); setSourceField(""); }}>
                {type.children.map((c) => <option key={c} value={c}>{types.find((t) => t.key === c)?.name ?? c}</option>)}
              </Select>
</Field>
          )}
          {kind === "rollup" && viaNow !== "self" && (
            <Field label="Aggregate">
<Select value={agg} onChange={(e) => { setAgg(e.target.value as Agg); setSourceField(""); }}>
                {(Object.keys(AGG_LABELS) as Agg[]).map((a) => <option key={a} value={a}>{AGG_LABELS[a]}</option>)}
              </Select>
</Field>
          )}
          {viaNow !== "self" && (!targets || selected) && (sources.length === 0
            ? <Alert tone="info" role="note" live="off">{source?.name ?? "That type"} has no field this can read.</Alert>
            : (
              <Field label={kind === "lookup" ? "Field to show" : "Of"}>
<Select value={sourceNow} onChange={(e) => setSourceField(e.target.value)}>
                  {sources.map(([v, l]) => <option key={v || "none"} value={v}>{l}</option>)}
                </Select>
</Field>
            ))}
          {viaNow === "self" && <p><small>The total hours logged on each record.</small></p>}
        </>)}

      <button className="fx-btn fx-btn-primary" type="submit" disabled={!ready || pending} title={why}>{pending ? "Saving…" : instant.type ? "Add column" : "Propose column"}</button>
    </form>
  );
}
