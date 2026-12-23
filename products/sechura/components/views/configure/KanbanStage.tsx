"use client";

import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Archive, EyeOff, MoreHorizontal, Palette, Pencil, Plus } from "lucide-react";
import { CHIP_COLOURS } from "@/lib/core/fields/colours";
import type { FieldDef, ObjectTypeDef, StageDef } from "@/lib/core/types";
import { labelsOf, nextColour, type Label } from "@/lib/ui/inplace";
import { MenuItem, Popover, PopoverContent } from "@/packages/brand/react/Popover";
import { LazyMenu } from "./Lazy";
import { toast } from "@/packages/brand/react/Toaster";
import { ICON_SM } from "@/components/ui/icons";
import { useLabels } from "./LabelEditor";
import { useMaybeConfigure, verb } from "./useConfigure";

function useStages(defs: ObjectTypeDef, field: FieldDef) {
  const labels = useLabels();
  const cfg = useMaybeConfigure();
  const all = labelsOf(defs, field);
  /** Answers whether the change applied (not refused, and not only proposed to the owner). */
  const save = async (next: Label[]) => {
    if (!labels) return false;
    const out = await labels.save(field, all, next);
    if (out.status === "error") toast(out.error ?? "That didn't go through.", { tone: "danger", duration: 9_000 });
    return out.status === "applied";
  };
  return { ok: !!labels && !!cfg?.canPropose, instant: !!cfg?.instant.type, all, save };
}

/**
 * Null: last. The same label edit as the menu's "Move left / right", so it applies for the owner and is
 * proposed for anyone else.
 */
export function useStageOrder(defs: ObjectTypeDef, field: FieldDef) {
  const { ok, all, save } = useStages(defs, field);
  return {
    ok,
    /** Answers whether the new order applied (false: refused or proposed, and the columns slide back). */
    move: async (stageId: string, before: string | null): Promise<boolean> => {
      const at = all.findIndex((l) => l.id === stageId);
      if (at < 0) return false;
      const next = all.filter((_, i) => i !== at);
      const to = before === null ? next.length : next.findIndex((l) => l.id === before);
      next.splice(to < 0 ? next.length : to, 0, all[at]!);
      return save(next);
    },
  };
}

/** `onHide` hides this column in the view, offered to whoever may save the view. */
export function KanbanStageMenu({ defs, field, stage, onHide }: { defs: ObjectTypeDef; field: FieldDef; stage: StageDef; onHide?: () => void }) {
  const { ok, instant, all, save } = useStages(defs, field);
  const anchor = useRef<HTMLSpanElement>(null);
  const [panel, setPanel] = useState<null | "rename" | "colour" | "add">(null);
  const [text, setText] = useState("");
  if (!ok && !onHide) return null;
  const at = all.findIndex((l) => l.id === stage.id);
  const live = all.filter((l) => !l.archived);
  const move = (d: -1 | 1) => {
    const next = [...all];
    const [x] = next.splice(at, 1);
    next.splice(Math.max(0, Math.min(next.length, at + d)), 0, x!);
    void save(next);
  };
  // Focus goes back to the column's menu button as the box closes.
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    const trigger = anchor.current?.parentElement?.querySelector<HTMLElement>(".sx-kanban-menu");
    setPanel(null);
    setError(null);
    requestAnimationFrame(() => trigger?.focus());
  };
  const submit = (how: "enter" | "away") => {
    const t = text.trim();
    if (!t) return how === "enter" ? setError(panel === "rename" ? "A column needs a name." : "Name the new column, or press Esc.") : close();
    close();
    if (panel === "rename") { if (t !== stage.label) void save(all.map((l, i) => (i === at ? { ...l, label: t } : l))); return; }
    const next = [...all];
    next.splice(at + 1, 0, { id: null, label: t, colour: nextColour(all), category: "open", archived: false });
    void save(next);
  };
  return (
    <>
      {panel !== null && <span ref={anchor} className="sx-head-anchor" aria-hidden="true" />}
      <LazyMenu className="sx-group-menu sx-kanban-menu" label={`${stage.label} column options`} icon={<MoreHorizontal {...ICON_SM} aria-hidden />} align="end" panelClass="sx-group-menu-panel">
          {ok && <MenuItem onSelect={() => { setText(stage.label); setError(null); setPanel("rename"); }}><Pencil {...ICON_SM} aria-hidden />{verb(instant, "Rename")}</MenuItem>}
          {ok && <MenuItem onSelect={() => setPanel("colour")}><Palette {...ICON_SM} aria-hidden />Change colour</MenuItem>}
          {ok && at > 0 && <MenuItem onSelect={() => move(-1)}><ArrowLeft {...ICON_SM} aria-hidden />Move left</MenuItem>}
          {ok && at < all.length - 1 && <MenuItem onSelect={() => move(1)}><ArrowRight {...ICON_SM} aria-hidden />Move right</MenuItem>}
          {ok && <MenuItem onSelect={() => { setText(""); setError(null); setPanel("add"); }}><Plus {...ICON_SM} aria-hidden />Add a column after</MenuItem>}
          {onHide && <MenuItem onSelect={onHide}><EyeOff {...ICON_SM} aria-hidden />Hide in this view</MenuItem>}
          {ok && live.length > 1 && <MenuItem tone="danger" onSelect={() => void save(all.map((l, i) => (i === at ? { ...l, archived: true } : l)))}><Archive {...ICON_SM} aria-hidden />{verb(instant, "Archive")}</MenuItem>}
      </LazyMenu>
      {panel !== null && <Popover open onOpenChange={(o) => { if (!o) { if (panel === "colour") close(); else submit("away"); } }} anchorRef={anchor}>
        <PopoverContent align="end" className="sx-col-panel" aria-label={panel === "colour" ? `Colour of ${stage.label}` : panel === "rename" ? `Rename ${stage.label}` : "New column"}>
          {panel === "colour" ? (
            <div className="sx-palette sx-palette-inline" data-fill="" role="radiogroup" aria-label={`Colour of ${stage.label}`}>
              {CHIP_COLOURS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={stage.colour === c} aria-label={c} className="sx-swatch" data-colour={c}
                  onClick={() => { close(); void save(all.map((l, i) => (i === at ? { ...l, colour: c } : l))); }} />
              ))}
            </div>
          ) : panel && (
            <form className="sx-describe" onSubmit={(e) => { e.preventDefault(); submit("enter"); }}>
              <label className="sx-field-label" htmlFor="sx-stage-name">{panel === "rename" ? "Name" : "New column"}</label>
              <input id="sx-stage-name" className="fx-input" data-autofocus maxLength={200} value={text} aria-invalid={error ? true : undefined}
                aria-describedby={error ? "sx-stage-name-error" : undefined}
                onFocus={(e) => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n); }}
                onChange={(e) => { setText(e.target.value); setError(null); }}
                onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }} />
              {error && <p id="sx-stage-name-error" className="fx-error" role="alert">{error}</p>}
              <div className="sx-describe-foot"><button type="submit" className="fx-btn fx-btn-primary fx-btn-sm">{verb(instant, panel === "rename" ? "Rename" : "Add")}</button></div>
            </form>
          )}
        </PopoverContent>
      </Popover>}
    </>
  );
}

export function AddStageColumn({ defs, field }: { defs: ObjectTypeDef; field: FieldDef }) {
  const { ok, instant, all, save } = useStages(defs, field);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  if (!ok) return null;
  const add = () => {
    const t = name.trim();
    setOpen(false); setName("");
    if (t) void save([...all, { id: null, label: t, colour: nextColour(all), category: "open", archived: false }]);
  };
  return (
    <div className="sx-kanban-add">
      {open ? (
        <input className="fx-input" aria-label="New column name" placeholder="Column name, then Enter" autoFocus value={name} maxLength={200}
          onChange={(e) => setName(e.target.value)} onBlur={add}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } if (e.key === "Escape") { setName(""); setOpen(false); } }} />
      ) : (
        <button type="button" className="sx-add-btn" onClick={() => setOpen(true)}><Plus {...ICON_SM} aria-hidden />{instant ? "New column" : "Propose a column"}</button>
      )}
    </div>
  );
}
