"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Plus, TriangleAlert, X } from "lucide-react";
import { CHIP_COLOURS } from "@/lib/core/fields/colours";
import type { ObjectTypeDef } from "@/lib/core/types";
import type { ColourRule } from "@/lib/core/views/types";
import type { Person } from "@/lib/ui/directory";
import { completeRules, composeRules, parseRules, type RuleSet } from "@/lib/ui/filter-rules";
import { unusableRules } from "@/lib/ui/colour-rules";
import { resolveColumns } from "@/components/views/table/columns";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Select } from "@/components/ui/Select";
import { ICON_SM } from "@/components/ui/icons";
import { FilterBody } from "./ToolbarPanels";
import { useConfigure, verb } from "./useConfigure";

/**
 * The first matching rule wins per target; row and cell rules coexist. A rule's name is carried by the row's
 * accessible description and the edge's tooltip, because colour is never the only signal.
 */
type Draft = { name: string; target: string; colour: string; set: RuleSet };

export function ColourRules({ defs, people, viewKey, columns, rules: initial, onClose }: {
  defs: ObjectTypeDef; people: readonly Person[]; viewKey: string; columns: readonly string[];
  rules: ColourRule[]; onClose: () => void;
}) {
  const { change, instant } = useConfigure();
  const [drafts, setDrafts] = useState<Draft[]>(() => initial.map((r) => ({ name: r.name ?? "", target: r.target ?? "", colour: r.colour, set: parseRules(r.when) })));
  const broken = new Set(unusableRules(defs, initial));
  const targets = [{ id: "", label: "Whole row" }, ...resolveColumns(defs, columns).filter((c) => c.key !== "number").map((c) => ({ id: c.key, label: `${c.label} cell` }))];
  const set = (i: number, p: Partial<Draft>) => setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...p } : d)));
  const [invalid, setInvalid] = useState<{ set: RuleSet } | null>(null);
  const warning = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (invalid) warning.current?.focus(); }, [invalid]);
  async function save() {
    const colouring: ColourRule[] = [];
    for (const d of drafts) {
      const when = composeRules(d.set);
      if (!when || !completeRules(d.set)) {
        setInvalid({ set: d.set });
        return;
      }
      colouring.push({ when, colour: d.colour, ...(d.name.trim() ? { name: d.name.trim().slice(0, 60) } : {}), ...(d.target ? { target: d.target } : {}) });
    }
    onClose();
    await change([], { summary: colouring.length ? "Changed the colour rules" : "Removed the colour rules", view: { key: viewKey, patch: { colouring } } });
  }
  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="lg" closeLabel="Close" className="sx-colour-rules">
        <DialogTitle>Colour</DialogTitle>
        <DialogDescription>Rows or cells that match a rule take its colour, on this view for everyone. For each row, and for each cell, the first rule that matches wins.</DialogDescription>
        <ol className="sx-colour-list">
          {drafts.map((d, i) => (
            <li key={i} className="sx-colour-card" data-colour={d.colour}>
              <div className="sx-colour-head">
                <input className="fx-input fx-input-sm" aria-label={`Name of rule ${i + 1}`} placeholder="Name it (e.g. Overdue)" maxLength={60} value={d.name} onChange={(e) => set(i, { name: e.target.value })} />
                <Select label={`What rule ${i + 1} colours`} value={d.target} options={targets} onChange={(target) => set(i, { target })} />
                <span className="sx-palette-row" role="radiogroup" aria-label={`Colour for rule ${i + 1}`}>
                  {CHIP_COLOURS.map((c) => <button key={c} type="button" role="radio" aria-checked={d.colour === c} aria-label={c} className="sx-swatch" data-colour={c} onClick={() => set(i, { colour: c })} />)}
                </span>
                {i > 0 && <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Move rule ${i + 1} up`} title="Earlier rules win"
                  onClick={() => setDrafts((ds) => { const n = [...ds]; [n[i - 1], n[i]] = [n[i]!, n[i - 1]!]; return n; })}><ArrowUp {...ICON_SM} aria-hidden /></button>}
                <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Remove rule ${i + 1}`} onClick={() => setDrafts((ds) => ds.filter((_, j) => j !== i))}><X {...ICON_SM} aria-hidden /></button>
              </div>
              {broken.has(i) && i < initial.length && (
                <p className="sx-panel-note" role="note"><TriangleAlert {...ICON_SM} aria-hidden /> This rule names a column that has been archived (or looks at linked records), so the table skips it.</p>
              )}
              {invalid?.set === d.set && (
                <p className="sx-labels-error" role="alert" tabIndex={-1} ref={warning}>
                  Finish the conditions for rule {i + 1} or remove the rule before saving.
                </p>
              )}
              <FilterBody defs={defs} people={people} set={d.set} update={(s) => set(i, { set: s })} title="When" />
            </li>
          ))}
        </ol>
        {drafts.length < 10 && (
          <button type="button" className="sx-add-btn" onClick={() => setDrafts((ds) => [...ds, { name: "", target: "", colour: "sky", set: { join: "all", items: [{ kind: "rule", left: "a.title", op: "contains", value: null }], rest: [] } }])}>
            <Plus {...ICON_SM} aria-hidden />Add a rule
          </button>
        )}
        <DialogFooter>
          <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="fx-btn fx-btn-primary" onClick={() => void save()}>{verb(instant.board, "Save")}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
