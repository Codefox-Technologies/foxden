"use client";

import { useRef, useState, type ReactNode } from "react";
import { toast } from "@/packages/brand/react/Toaster";
import { ArrowDown, ArrowUp, ChevronRight, ChevronsDownUp, ChevronsUpDown, Archive, Copy, MoreHorizontal, Palette, Pencil, Plus } from "lucide-react";
import { CHIP_COLOURS } from "@/lib/core/fields/colours";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import type { GroupSummary } from "@/lib/core/query/list";
import { labelsOf, nextColour, type Label } from "@/lib/ui/inplace";
import { MenuItem, Popover, PopoverContent } from "@/packages/brand/react/Popover";
import { LazyMenu } from "./Lazy";
import { ICON, ICON_SM } from "@/components/ui/icons";
import { DistributionBar, type StageLooks } from "@/components/views/table/Sections";
import { useLabels } from "./LabelEditor";
import { useConfigure, verb } from "./useConfigure";
import { InlineError, inlineResult, useInlineEdit } from "@/components/ui/inline-edit";
import { nounsOf } from "@/lib/core/roles";

/**
 * When the table is grouped by a dropdown or a status, its options ARE the groups, so every edit here is a
 * label edit of that field through the change-set path. "Collapse all" is view state only.
 */
const plural = (n: number, noun: string, defs: ObjectTypeDef) => `${n.toLocaleString("en-GB")} ${n === 1 ? noun : nounsOf(defs).many.toLowerCase()}`;

export function ConfigurableGroupHeader({ g, field, defs, noun, looks, onCollapseAll, onExpandAll, onDuplicate }: {
  g: { key: unknown; label: string; colour?: string; count: number; collapsed: boolean; section: { summary: GroupSummary } | null; toggle: () => void; select?: ReactNode };
  field: FieldDef | null; defs: ObjectTypeDef; noun: string; looks: StageLooks;
  onCollapseAll: () => void; onExpandAll: () => void;
  onDuplicate?: () => void;
}) {
  const labels = useLabels();
  const { instant, canPropose } = useConfigure();
  const editable = !!field && !!labels && canPropose && g.key !== null && g.key !== undefined && (field.type === "select" || field.type === "status");
  const [panel, setPanel] = useState<null | "colour" | "add">(null);
  const [fresh, setFresh] = useState("");
  const anchor = useRef<HTMLSpanElement>(null);
  const all = field && editable ? labelsOf(defs, field) : [];
  const idOf = (l: Label) => (field?.type === "status" ? l.key : l.id);
  const at = all.findIndex((l) => idOf(l) === g.key);

  async function save(next: Label[], summary: string) {
    if (!field || !labels) return;
    const out = await labels.save(field, all, next);
    if (out.status === "error") toast(out.error ?? "That didn't go through.", { tone: "danger", duration: 9_000 });
    void summary;
  }
  const patch = (p: Partial<Label>) => all.map((l, i) => (i === at ? { ...l, ...p } : l));
  const rename = useInlineEdit({
    value: g.label, version: defs, required: true, emptyMessage: "A group needs a name. Type one, or press Escape.",
    onSave: async (n) => (field && labels ? inlineResult(await labels.save(field, all, patch({ label: n }))) : { status: "refused" }),
  });
  const nameBtn = useRef<HTMLButtonElement | null>(null);
  function move(d: -1 | 1) {
    const next = [...all];
    const [x] = next.splice(at, 1);
    next.splice(Math.max(0, Math.min(next.length, at + d)), 0, x!);
    void save(next, `Moved group ${g.label}`);
  }
  async function addAfter() {
    const t = fresh.trim();
    setPanel(null);
    setFresh("");
    if (!t) return;
    const next = [...all];
    next.splice(at + 1, 0, { id: null, label: t, colour: nextColour(all), archived: false, ...(field?.type === "status" ? { category: "open" as const } : {}) });
    await save(next, `Added group ${t}`);
  }
  const startRename = (from?: HTMLElement | null) => rename.start(from ?? nameBtn.current);
  return (
    <div role="rowheader" className="sx-group-head">
      {g.select}
      {/* The chevron folds the group (F2 on it renames). */}
      <button type="button" className="sx-group-fold" aria-expanded={!g.collapsed} aria-label={`${g.label} ${plural(g.count, noun, defs)}`}
        title={g.collapsed ? "Expand" : "Collapse"} onClick={g.toggle}
        onKeyDown={(e) => { if (editable && e.key === "F2") { e.preventDefault(); startRename(e.currentTarget); } }}>
        <ChevronRight {...ICON} aria-hidden className="sx-chevron" />
      </button>
      {rename.editing ? (
        <span className="sx-inline">
          <input className="sx-group-input" aria-label={`Rename group ${g.label}`} maxLength={200} {...rename.field} />
          <InlineError edit={rename} />
        </span>
      ) : editable ? (
        <button type="button" ref={(el) => { nameBtn.current = el; rename.homeRef(el); }} className="sx-group-name" data-renames="" data-flash={rename.flash || undefined}
          aria-label={`${verb(instant.type, "Rename group")} ${rename.shown}`}
          title={`${rename.shown} (${instant.type ? "click to rename" : "click to propose a new name"})`} onClick={() => startRename()}>
          <span className="sx-group-title">{rename.shown}</span>
        </button>
      ) : (
        // Pointer sugar: the chevron is the keyboard's way to fold.
        <span className="sx-group-name" aria-hidden="true" title={g.label} onClick={g.toggle}><span className="sx-group-title">{g.label}</span></span>
      )}
      <span className="sx-group-count" aria-hidden="true">{plural(g.count, noun, defs)}</span>
      {g.collapsed && g.section?.summary.stages && g.section.summary.stages.length > 0 && <DistributionBar stages={g.section.summary.stages} total={g.count} looks={looks} compact />}
      {panel !== null && <span ref={anchor} className="sx-head-anchor" aria-hidden="true" />}
      <LazyMenu className="sx-group-menu" label={`${g.label} group options`} icon={<MoreHorizontal {...ICON_SM} aria-hidden />} panelClass="sx-group-menu-panel">
          {editable && <>
            <MenuItem onSelect={() => startRename()}><Pencil {...ICON_SM} aria-hidden />{verb(instant.type, "Rename group")}</MenuItem>
            <MenuItem onSelect={() => setPanel("colour")}><Palette {...ICON_SM} aria-hidden />Change colour</MenuItem>
            {at > 0 && <MenuItem onSelect={() => move(-1)}><ArrowUp {...ICON_SM} aria-hidden />Move group up</MenuItem>}
            {at >= 0 && at < all.length - 1 && <MenuItem onSelect={() => move(1)}><ArrowDown {...ICON_SM} aria-hidden />Move group down</MenuItem>}
            <MenuItem onSelect={() => setPanel("add")}><Plus {...ICON_SM} aria-hidden />Add group below</MenuItem>
            {onDuplicate && <MenuItem onSelect={onDuplicate}><Copy {...ICON_SM} aria-hidden />Duplicate group</MenuItem>}
            <div role="separator" className="fx-menu-sep" />
          </>}
          <MenuItem onSelect={onCollapseAll}><ChevronsDownUp {...ICON_SM} aria-hidden />Collapse all groups</MenuItem>
          <MenuItem onSelect={onExpandAll}><ChevronsUpDown {...ICON_SM} aria-hidden />Expand all groups</MenuItem>
          {editable && <MenuItem tone="danger" onSelect={() => void save(patch({ archived: true }), `Archived group ${g.label}`)}><Archive {...ICON_SM} aria-hidden />{verb(instant.type, "Archive group")}</MenuItem>}
      </LazyMenu>
      {/* A click away from "Add group below" adds what was typed (Escape in its box leaves it). */}
      {panel !== null && <Popover open onOpenChange={(o) => { if (!o) { if (panel === "add" && fresh.trim()) void addAfter(); else setPanel(null); } }} anchorRef={anchor}>
        <PopoverContent align="start" className="sx-col-panel" aria-label={panel === "colour" ? `Colour of ${g.label}` : "New group"}>
          {panel === "colour" && (
            <div className="sx-palette sx-palette-inline" role="radiogroup" aria-label={`Colour of ${g.label}`}>
              {CHIP_COLOURS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={g.colour === c} aria-label={c} className="sx-swatch" data-colour={c}
                  onClick={() => { setPanel(null); void save(patch({ colour: c }), `Recoloured group ${g.label}`); }} />
              ))}
            </div>
          )}
          {panel === "add" && (
            <form className="sx-describe" onSubmit={(e) => { e.preventDefault(); void addAfter(); }}>
              <label className="sx-field-label" htmlFor="sx-new-group">New group</label>
              <input id="sx-new-group" className="fx-input" autoFocus data-autofocus="" maxLength={200} value={fresh} onChange={(e) => setFresh(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setFresh(""); setPanel(null); } }} />
              <div className="sx-describe-foot"><button type="submit" className="fx-btn fx-btn-primary fx-btn-sm">{verb(instant.type, "Add group")}</button></div>
            </form>
          )}
        </PopoverContent>
      </Popover>}
    </div>
  );
}

export function AddGroupRow({ field, defs }: { field: FieldDef; defs: ObjectTypeDef }) {
  const labels = useLabels();
  const { instant } = useConfigure();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!labels) return null;
  const close = (refocus: boolean) => { setOpen(false); setName(""); setError(null); if (refocus) requestAnimationFrame(() => button.current?.focus()); };
  async function add(refocus: boolean) {
    const t = name.trim();
    if (!t) return close(refocus);
    if (busy.current) return;
    busy.current = true;
    const all = labelsOf(defs, field);
    const out = await labels!.save(field, all, [...all, { id: null, label: t, colour: nextColour(all), archived: false, ...(field.type === "status" ? { category: "open" as const } : {}) }]);
    busy.current = false;
    if (out.status === "error") { setOpen(true); setError(out.error ?? "That group wasn't added."); return; }
    close(refocus);
  }
  return open ? (
    <span className="sx-inline">
      <input className="sx-add-input sx-add-group-input" aria-label="New group name" placeholder="Group name, then Enter" autoFocus value={name} maxLength={200}
        aria-invalid={error ? true : undefined} onChange={(e) => { setName(e.target.value); setError(null); }} onBlur={() => void add(false)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); void add(true); } if (e.key === "Escape") { e.preventDefault(); close(true); } }} />
      {error && <span role="alert" className="sx-inline-error">{error}</span>}
    </span>
  ) : (
    <button ref={button} type="button" className="sx-add-btn sx-add-group" onClick={() => setOpen(true)}><Plus {...ICON_SM} aria-hidden />{instant.type ? "New group" : "Propose a group"}</button>
  );
}
