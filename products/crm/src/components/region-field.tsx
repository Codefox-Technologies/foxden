"use client";

import { useToastError } from "@/components/toasts";
import { createContext, useContext, useEffect, useState, useTransition, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { buttonClass } from "@brand/react/controls";
import { Input, Select } from "@/components/ui";
import { EditOptionList } from "@/components/edit-option-list";
import { createOptionAction } from "@/app/(crm)/option-list-actions";
import { CellEdit } from "@/components/cell-edit";
import type { OptionItem } from "@/modules/settings/option-lists";

/**
 * The region picker (PLAT-18, Corwin): the instance's region list, read
 * once per request by the CRM's layout and handed down here, so every record
 * form's region field offers it without a query of its own. An admin edits
 * the list with "Edit list…" beside the field, or adds the region they need
 * with "Add…" on the picker. A record's own region stays and shows, on the
 * list or not. With no list (a fresh install) the field is free text.
 */
type Regions = { items: readonly OptionItem[]; admin: boolean };
const RegionsContext = createContext<Regions>({ items: [], admin: false });

export function RegionsProvider({ value, children }: { value: Regions; children: ReactNode }) {
  return <RegionsContext.Provider value={value}>{children}</RegionsContext.Provider>;
}

const ADD = "__add_region__";

/** Drop-in for the region `<Input name="location">`: the same props, `defaultValue` the record's region. */
export function RegionField({ defaultValue, name = "location", ...props }: Omit<ComponentProps<"input">, "defaultValue"> & { defaultValue?: string | null }) {
  const t = useTranslations("configKit");
  const { items, admin } = useContext(RegionsContext);
  const [value, setValue] = useState(defaultValue ?? "");
  const [added, setAdded] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const toastWords = useTranslations("common.toast");
  const fail = useToastError();
  const [editing, setEditing] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [pending, start] = useTransition();
  useEffect(() => setMounted(true), []);

  const offered = [...items.filter((i) => i.active).map((i) => ({ value: i.key, label: i.label })), ...added.map((a) => ({ value: a, label: a }))];
  // The record's own region, on the list or not: never rewritten by opening the form.
  if (value && !offered.some((o) => o.value === value)) offered.push({ value, label: value });

  const add = () => {
    const words = draft.trim();
    if (!words) return;
    start(async () => {
      let saved: Awaited<ReturnType<typeof createOptionAction>>;
      try {
        saved = await createOptionAction("region", { label: words, value: words });
      } catch (error) {
        fail(toastWords("failed"), error);
        return;
      }
      if (saved.error) return setError(saved.error);
      setAdded((list) => [...list, words]);
      setValue(words);
      setAdding(false);
      setDraft("");
      setError(null);
    });
  };

  // The editor is a dialog with forms of its own, so it renders outside the record's form.
  const editor =
    admin && mounted
      ? createPortal(
          <div onSubmit={(e) => e.stopPropagation()}>
            <EditOptionList list="region" title={t("regions")} items={items} open={editing} onOpenChange={setEditing} />
          </div>,
          document.body,
        )
      : null;
  const editButton = admin ? (
    <button type="button" className={buttonClass({ variant: "ghost", size: "xs" })} onClick={() => setEditing(true)}>
      {t("editList")}
    </button>
  ) : null;

  const field =
    items.length === 0 && added.length === 0 ? (
      <Input name={name} defaultValue={defaultValue ?? ""} {...props} />
    ) : adding ? (
      <div className="flex gap-2">
        <Input
          id={props.id}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={t("regionNew")}
          maxLength={60}
          aria-label={t("regionNew")}
          autoFocus
        />
        <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })} disabled={pending || !draft.trim()} onClick={add}>
          {t("add")}
        </button>
        <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => setAdding(false)}>
          {t("cancel")}
        </button>
        <input type="hidden" name={name} value={value} />
      </div>
    ) : (
      <Select
        id={props.id}
        aria-describedby={props["aria-describedby"]}
        name={name}
        required={props.required}
        value={value}
        onChange={(e) => (e.target.value === ADD ? setAdding(true) : setValue(e.target.value))}
      >
        <option value="">{t("regionNone")}</option>
        {offered.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        {admin ? <option value={ADD}>{t("regionAdd")}</option> : null}
      </Select>
    );

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">{field}</div>
        {editButton}
      </div>
      {error ? <p className="fx-error" role="alert">{error}</p> : null}
      {editor}
    </div>
  );
}

/**
 * A list's region cell on the same list (K1, Corwin): the picker of the
 * instance's regions, "Edit list…" its last choice for an admin. A region off
 * the list stays and shows; with no list the cell is free text, as before.
 */
export function RegionCellEdit(props: Omit<ComponentProps<typeof CellEdit>, "options" | "editList">) {
  const t = useTranslations("configKit");
  const { items, admin } = useContext(RegionsContext);
  const [editing, setEditing] = useState(false);
  if (items.length === 0) return <CellEdit {...props} />;
  const options = items.filter((i) => i.active || i.key === props.value).map((i) => ({ value: i.key, label: i.label }));
  return (
    <>
      <CellEdit {...props} options={options} editList={admin ? { label: t("editList"), open: () => setEditing(true) } : undefined} />
      {editing ? createPortal(<EditOptionList list="region" title={t("regions")} items={items} open onOpenChange={setEditing} />, document.body) : null}
    </>
  );
}
