"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, CornerDownLeft, FolderPlus, Plus, Upload, X } from "lucide-react";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import { labelsOf, nextColour } from "@/lib/ui/inplace";
import { MenuItem } from "@/packages/brand/react/Popover";
import { LazyMenu } from "./configure/Lazy";
import { ICON_SM } from "@/components/ui/icons";
import { useLabels } from "./configure/LabelEditor";
import { useConfigure } from "./configure/useConfigure";
import { defaultPlural } from "@/lib/core/roles";

export function NewItemButton({ noun, nouns = defaultPlural(noun), onNew, onNewGroup, onImport }: {
  noun: string; nouns?: string; onNew: () => void;
  /** Absent unless the table is grouped by a field new groups can be made in. */
  onNewGroup?: () => void;
  onImport?: () => void;
}) {
  const more = !!(onNewGroup || onImport);
  return (
    <span className="sx-new" data-split={more || undefined}>
      <button type="button" className="fx-btn fx-btn-primary fx-btn-sm sx-new-main" aria-label={`New ${noun}`} title={`New ${noun}`} onClick={onNew}>
        <Plus size={16} strokeWidth={2} aria-hidden />New{noun.length <= 16 && <span className="sx-new-noun">{noun}</span>}
      </button>
      {more && (
        <LazyMenu className="fx-btn fx-btn-primary fx-btn-sm sx-new-more" label="More ways to add" icon={<ChevronDown size={16} strokeWidth={2} aria-hidden />}>
            <MenuItem onSelect={onNew}><span className="fx-menu-icon"><Plus {...ICON_SM} /></span>New {noun}</MenuItem>
            {onNewGroup && <MenuItem onSelect={onNewGroup}><span className="fx-menu-icon"><FolderPlus {...ICON_SM} /></span>New group</MenuItem>}
            {onImport && <MenuItem onSelect={onImport}><span className="fx-menu-icon"><Upload {...ICON_SM} /></span>Import {nouns} from CSV or Excel…</MenuItem>}
        </LazyMenu>
      )}
    </span>
  );
}

/**
 * Adds through the board's own add path, the same one the group's "+ Add" row uses. A pasted column of lines
 * adds one record per line.
 */
export function NewItemComposer({ noun, target, onAdd, onPasteLines, onClose }: {
  noun: string;
  /** Null on an ungrouped board. */
  target: { label: string; colour: string | null } | null;
  onAdd: (title: string) => Promise<boolean>;
  onPasteLines?: (lines: string[]) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  async function submit() {
    const t = title.trim();
    if (!t) return;
    setBusy(true);
    const ok = await onAdd(t);
    setBusy(false);
    if (ok) { setTitle(""); setAdded((n) => n + 1); }
    requestAnimationFrame(() => input.current?.focus());
  }
  const Noun = `${noun[0]!.toUpperCase()}${noun.slice(1)}`;
  return (
    <div className="sx-newrow" data-colour={target?.colour ?? undefined} role="group" aria-label={`New ${noun}`} title={`New ${noun}`}>
      <span className="sx-newrow-bar" aria-hidden />
      {target && <span className="sx-newrow-where">{target.label}</span>}
      <input ref={input} className="sx-newrow-input" aria-label={`New ${noun} title`} placeholder={`${Noun} name`} autoFocus disabled={busy}
        value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); void submit(); }
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
        }}
        onPaste={(e) => {
          const lines = e.clipboardData.getData("text/plain").split(/\r?\n/).map((l) => l.split("\t")[0]!.trim()).filter(Boolean);
          if (lines.length < 2 || !onPasteLines) return;
          e.preventDefault();
          onPasteLines(lines);
        }} />
      <span className="sx-newrow-hint" aria-hidden>{added ? `${added} added · ` : ""}<CornerDownLeft size={12} strokeWidth={2} /> to add, Esc to close</span>
      <button type="button" className="fx-btn fx-btn-primary fx-btn-xs" disabled={busy || !title.trim()} onClick={() => void submit()}>{busy ? "Adding…" : "Add"}</button>
      <button type="button" className="sx-icon-btn sx-newrow-close" aria-label="Close" onClick={onClose}><X size={16} strokeWidth={1.75} aria-hidden /></button>
    </div>
  );
}

export function NewGroupComposer({ field, defs, onClose }: { field: FieldDef; defs: ObjectTypeDef; onClose: () => void }) {
  const labels = useLabels();
  const { instant } = useConfigure();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const all = labelsOf(defs, field);
  const colour = nextColour(all);
  useEffect(() => { if (!labels) onClose(); }, [labels, onClose]);
  async function add() {
    const t = name.trim();
    if (!t || !labels || busy) return;
    setBusy(true);
    const out = await labels.save(field, all, [...all, { id: null, label: t, colour, archived: false, ...(field.type === "status" ? { category: "open" as const } : {}) }]);
    setBusy(false);
    if (out.status === "error") return setError(out.error ?? "That group wasn't added.");
    onClose();
  }
  return (
    <div className="sx-newrow" data-colour={colour} role="group" aria-label="New group">
      <span className="sx-newrow-bar" aria-hidden />
      <span className="sx-newrow-where"><FolderPlus size={14} strokeWidth={1.75} aria-hidden />{instant.type ? "New group" : "Propose a group"} in {field.name}</span>
      <span className="sx-inline sx-newrow-field">
        <input className="sx-newrow-input" aria-label="New group name" placeholder="Group name" autoFocus value={name} maxLength={200} readOnly={busy}
          aria-invalid={error ? true : undefined} onChange={(e) => { setName(e.target.value); setError(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(); } if (e.key === "Escape") { e.preventDefault(); onClose(); } }} />
        {error && <span role="alert" className="sx-inline-error">{error}</span>}
      </span>
      <button type="button" className="fx-btn fx-btn-primary fx-btn-xs" disabled={busy || !name.trim()} onClick={() => void add()}>{busy ? "Adding…" : "Add group"}</button>
      <button type="button" className="sx-icon-btn sx-newrow-close" aria-label="Close" onClick={onClose}><X size={16} strokeWidth={1.75} aria-hidden /></button>
    </div>
  );
}
