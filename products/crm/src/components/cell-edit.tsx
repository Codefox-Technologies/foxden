"use client";

import { useToastError } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Select } from "@brand/react/controls";
import { cx } from "@/components/ui";
import { unfinishedEntry, type InlineOption } from "@/components/inline-edit";
import { MoneyPicker, RelationPicker } from "@/components/record/custom-field-inputs";
import type { LinkTarget } from "@/modules/custom-fields/values";

/**
 * What a cell's box is: a dropdown, the browser's own box for the type, or
 * (Corwin) the record page's own popover for an amount and its currency
 * (`money`, the field's currencies) or a linked record (`relation`, its type).
 */
export type CellBox = {
  options?: InlineOption[];
  inputType?: "text" | "number" | "date" | "email" | "tel" | "url";
  money?: readonly string[];
  relation?: LinkTarget;
};

const EDIT_LIST = "__edit_list__";

/**
 * A list cell edited where it sits, as in a spreadsheet (Corwin, Twenty's
 * table): a click, or Enter on the focused cell, opens the box in the cell;
 * Enter or leaving it saves, Escape puts it back, Tab saves and opens the next
 * editable cell (Shift+Tab the one before). The save is the record page's own
 * server action, so the same permissions and checks apply; a refusal puts the
 * old value back and says why in the cell. Below 640px the cell is not an
 * editor at all (globals.css): a tap opens the record, as it always did.
 */
export function CellEdit({
  value,
  action,
  label,
  options,
  inputType = "text",
  money,
  relation,
  editList,
  children,
  className,
}: {
  /** What the box starts from: the raw value (an id, a slug, YYYY-MM-DD), not its label. */
  value: string | null | undefined;
  action: (value: string) => Promise<{ error?: string } | void>;
  /** The column's name, for the box's label and the cell's. */
  label: string;
  options?: CellBox["options"];
  inputType?: CellBox["inputType"];
  money?: CellBox["money"];
  relation?: CellBox["relation"];
  /** An admin's "Edit list…", the dropdown's last choice: it closes the cell and opens the list's editor. */
  editList?: { label: string; open: () => void };
  /** The cell as the list draws it. */
  children: ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toastWords = useTranslations("common.toast");
  const fail = useToastError();
  const [saving, setSaving] = useState<string | null>(null);
  const [, start] = useTransition();
  const host = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const settled = useRef(false);
  const initial = value ?? "";

  useEffect(() => {
    if (editing) {
      box.current?.focus();
      if (box.current instanceof HTMLInputElement && inputType === "text") box.current.select();
    }
  }, [editing, inputType]);
  // The new value has arrived from the server: the typed one gives way to it.
  useEffect(() => setSaving(null), [value]);

  const open = () => {
    settled.current = false;
    setError(null);
    setEditing(true);
  };

  /** The editable cell after (1) or before (-1) this one, in reading order. */
  const neighbour = (step: 1 | -1) => {
    const all = [...document.querySelectorAll<HTMLElement>("[data-cell-edit]")];
    const me = host.current;
    if (!me) return null;
    const after = (el: HTMLElement) => Boolean(me.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    return step === 1 ? all.find(after) : all.reverse().find((el) => !after(el) && !me.contains(el));
  };

  const finish = (next: string | null, then?: "focus" | 1 | -1) => {
    if (settled.current) return;
    settled.current = true;
    setEditing(false);
    const target = typeof then === "number" ? neighbour(then) : null;
    // Opened after this one closes, so its box takes the focus.
    if (target) requestAnimationFrame(() => target.click());
    else if (then === "focus") requestAnimationFrame(() => host.current?.querySelector<HTMLElement>("[data-cell-edit]")?.focus());
    if (next === null || next.trim() === initial) return;
    const typed = next.trim();
    setSaving(typed);
    start(async () => {
      let res: Awaited<ReturnType<typeof action>>;
      try {
        res = await action(typed);
      } catch (error) {
        setSaving(null);
        fail(toastWords("failed"), error);
        return;
      }
      if (res && res.error) {
        setSaving(null);
        setError(res.error);
        return;
      }
      router.refresh();
    });
  };

  const keys = (e: KeyboardEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      finish(null, "focus");
    } else if (e.key === "Tab" || (e.key === "Enter" && !options)) {
      // A dropdown's Enter opens its list, and a pick saves (onChange). Read
      // the box itself: on the suite's dropdown the key lands on its trigger.
      const el = box.current;
      // Half-typed number or date: the box stays and says why.
      const why = el instanceof HTMLInputElement ? unfinishedEntry(inputType, el.validity) : null;
      e.preventDefault();
      if (why) return setError(why);
      finish(el?.value ?? null, e.key === "Tab" ? (e.shiftKey ? -1 : 1) : "focus");
    }
  };

  // Money and a linked record edit in the record page's popover, which saves itself.
  if (money || relation) {
    const save = async (typed: string) => {
      const res = await action(typed);
      if (!(res && res.error)) router.refresh();
      return res;
    };
    return (
      <span className={cx("block", className)}>
        {money ? (
          <MoneyPicker label={label} currencies={money} value={initial} display={children} onSave={save} />
        ) : (
          <RelationPicker label={label} target={relation!} value={initial ? { id: initial, name: initial } : null} display={initial ? children : null} onSave={save} />
        )}
      </span>
    );
  }

  if (editing) {
    const shared = "fx-input-sm w-full min-w-0";
    return (
      <span ref={host} className={cx("fx-cell-editing", className)}>
        {options ? (
          <Select ref={box} aria-label={label} className={cx("fx-select", shared)} defaultValue={initial} onKeyDown={keys} onChange={(e) => (editList && e.target.value === EDIT_LIST ? (finish(null, "focus"), editList.open()) : finish(e.target.value, "focus"))} onBlur={() => finish(box.current?.value ?? null)}>
            <option value="">—</option>
            {/* A value off the list (an import's own spelling) stays pickable, so a save never drops it. */}
            {initial && !options.some((o) => o.value === initial) ? <option value={initial}>{initial}</option> : null}
            {options.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
            {editList ? <option value={EDIT_LIST}>{editList.label}</option> : null}
          </Select>
        ) : (
          <input
            ref={box}
            type={inputType}
            aria-label={label}
            className={cx("fx-input", shared)}
            defaultValue={initial}
            onKeyDown={keys}
            onBlur={(e) => {
              if (settled.current) return;
              const why = unfinishedEntry(inputType, e.target.validity);
              if (why) {
                setError(why);
                finish(null);
              } else finish(e.target.value);
            }}
          />
        )}
        {error ? <span className="mt-0.5 block text-xs text-danger-600" role="alert">{error}</span> : null}
      </span>
    );
  }

  return (
    <span ref={host} className={cx("block", className)}>
      <button type="button" data-cell-edit="" className="fx-cell-edit" onClick={open} aria-label={`${label}: edit`} title={`Edit ${label}`} aria-busy={saving !== null || undefined}>
        {saving !== null ? <span className="opacity-60">{options?.find((o) => o.value === saving)?.label ?? (saving || "—")}</span> : children}
      </button>
      {error ? <span className="block text-xs text-danger-600" role="alert">{error}</span> : null}
    </span>
  );
}
