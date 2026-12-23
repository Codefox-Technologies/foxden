"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { Person, TeamRef } from "@/lib/ui/directory";
import { FieldValue } from "@/components/fields/FieldValue";
import { FieldEditor, FloatingEditor, floats } from "@/components/fields/FieldEditor";
import { ColourFill } from "@/components/fields/ColourDot";
import { isInlineEditable } from "@/components/fields/format";
import { kindIcon } from "@/components/views/configure/kinds";
import { LinkPicker, type LinkApi } from "@/components/fields/LinkPicker";
import { isLinkField } from "@/lib/ui/field-kinds";
import { CARD_CHIPS } from "@/lib/ui/link-chips";
import { UserRound } from "lucide-react";
import { ChangedField, type EditConflict } from "@/components/live/Presence";

/**
 * The same editors the table uses, and the board's own save. A value that can't be edited here (a formula, a
 * file) just shows.
 */
export interface CardFieldProps {
  row: RecordRow; field: FieldDef; defs: ObjectTypeDef; people: readonly Person[]; teams: readonly TeamRef[];
  canEdit: boolean;
  onCommit?: (recordId: Id, column: string, value: unknown) => void;
  onOpen: (id: Id) => void;
  /** "pill": the value alone, as a compact block (a gallery card's status on its cover); "row" (default): name and value. */
  variant?: "row" | "pill";
  /** The board's link commands and the row the server answers with: a link field edits here only with both. */
  linkApi?: LinkApi;
  onRow?: (row: RecordRow) => void;
}

/** A press on a card's own surface opens it; a press on anything that acts (a value, a menu, a link, a picker) doesn't. */
export const CARD_ACTS = "a, button, input, textarea, select, label, [role='menu'], [role='menuitem'], [role='option'], [role='listbox'], [popover], .sx-float, .sx-cf-value[data-editable], [data-cf-editing]";

const FLASH_MS = 700;

export function CardField({ row, field, defs, people, teams, canEdit, onCommit, onOpen, variant = "row", linkApi, onRow }: CardFieldProps) {
  const cell = useRef<HTMLDivElement>(null);
  const shownId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const [flash, setFlash] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const value = row.values[field.key] ?? null;
  /** The value the editor opened on: somebody else's change to it meanwhile is asked about, as in the table, not written over. */
  const opened = useRef<unknown>(null);
  const [conflict, setConflict] = useState<EditConflict | null>(null);
  // A link edits through its own commands, as the table's link cell does (never through saveCell).
  const link = canEdit && !!linkApi && !!onRow && isLinkField(field) && !field.archivedAt && !field.conversionId;
  const editable = link || (canEdit && !!onCommit && isInlineEditable(field));
  const floating = link || floats(field);
  const Icon = kindIcon(field.type);

  const close = (refocus: boolean) => {
    setEditing(false);
    if (refocus) requestAnimationFrame(() => button.current?.focus());
  };
  const commit = (v: unknown) => {
    close(true);
    if (JSON.stringify(v ?? null) === JSON.stringify(value)) return;
    if (editing && JSON.stringify(opened.current) !== JSON.stringify(value)) return setConflict({ row, column: field.key, value: v });
    save(v);
  };
  const save = (v: unknown) => {
    onCommit!(row.id, field.key, v);
    setFlash(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setFlash(false), FLASH_MS);
  };

  const stage = field.type === "status" ? defs.stages.get(field.id)?.find((x) => x.key === value) : undefined;
  let shown: ReactNode;
  if (stage) {
    shown = <ColourFill colour={stage.colour} label={stage.label} />;
  } else if (value === null || (Array.isArray(value) && value.length === 0)) {
    shown = field.type === "person" || field.type === "people"
      ? <span className="sx-cf-empty sx-cf-nobody" aria-label="Nobody"><UserRound size={16} strokeWidth={1.5} aria-hidden /></span>
      : <span className="sx-cf-empty" aria-label="Empty" />;
  } else {
    shown = <FieldValue field={field} value={value} defs={defs} people={people} teams={teams} onOpen={onOpen} chips={CARD_CHIPS} ai={row.ai?.[field.key]} cell />;
  }
  const choice = field.type === "select" ? field.options.choices?.find((c) => c.id === value) : undefined;
  const fill = !!stage || !!choice;
  const inline = editing && !floating && field.type !== "checkbox";

  return (
    <div className="sx-cf" data-type={field.type} data-variant={variant}>
      {variant === "row" && <span className="sx-cf-label" title={field.name}><Icon size={14} strokeWidth={1.75} aria-hidden /><span>{field.name}</span></span>}
      <div ref={cell} className="sx-cf-value" data-fill={fill || undefined} data-editable={editable || undefined}
        data-cf-editing={editing || undefined} data-flash={flash || undefined}
        // A star is pressed straight on the card, as in the table: it sets that many, or clears the same again
        // (the cell's button, which opens the number box, stays the keyboard path).
        onClick={editable && field.type === "rating" ? (e) => {
          const star = (e.target as HTMLElement).closest<HTMLElement>("[data-star]");
          if (!star) return;
          e.stopPropagation();
          const n = Number(star.dataset.star);
          commit(n === value ? null : n);
        } : undefined}>
        {inline ? (
          <FieldEditor field={field} value={value} defs={defs} people={people} teams={teams} onCommit={commit} onCancel={() => close(true)} />
        ) : (
          <>
            {editable && (
              // Named for what it does, described by what it holds ("Owner: edit", "Mo Member").
              <button ref={button} type="button" className="sx-cf-hit" aria-label={`${field.name}: edit`} aria-describedby={shownId} aria-haspopup={floating ? "dialog" : undefined}
                aria-expanded={floating ? editing : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  if (field.type === "checkbox") return commit(value !== true);
                  opened.current = value;
                  setEditing(true);
                }} />
            )}
            <span id={shownId} className="sx-cf-shown" aria-hidden={editable || undefined}>{shown}</span>
          </>
        )}
        {/* In the body, not the card: focusing a picker inside the board's scrolling columns scrolled them. */}
        {editing && floating && createPortal(
          <FloatingEditor anchorRef={cell} label={`Edit ${field.name}`} onCancel={() => close(true)}>
            {link
              ? <LinkPicker field={field} recordId={row.id} cell={value} api={linkApi!} onOpen={onOpen} onClose={() => close(true)}
                onRow={(r) => { onRow!(r); setFlash(true); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setFlash(false), FLASH_MS); }} />
              : <FieldEditor field={field} value={value} defs={defs} people={people} teams={teams} onCommit={commit} onCancel={() => close(true)} />}
          </FloatingEditor>, document.body,
        )}
        {conflict && <ChangedField conflict={conflict} people={people} take={() => setConflict(null)} keep={() => { setConflict(null); save(conflict.value); }} />}
      </div>
    </div>
  );
}
