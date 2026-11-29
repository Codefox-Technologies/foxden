"use client";

import { useState } from "react";
import { useActionState } from "@/components/toasts";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronDown, Plus } from "lucide-react";
import { Dialog } from "@brand/react/Dialog";
import { ModalContent, ModalFooter } from "@/components/modal";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { RowActions } from "@brand/react/RowActions";
import { Button, Field, Input, Select } from "@/components/ui";
import { SALES_CYCLE } from "@/modules/dashboards/sales-cycle";
import { createDashboardAction, type DashboardActionState } from "./actions";
import { useDeleteAction, useRename } from "./dashboard-settings";

/** A dashboard as the switcher lists it. */
export interface SwitcherItem {
  id: string;
  name: string;
  mine: boolean;
  /** Saved as a template: listed under Templates, and offered by Start from. */
  template?: boolean;
  /** The owner renames it; the owner, or an admin once it is shared, deletes it (the service's rules). */
  canEdit?: boolean;
  canDelete?: boolean;
}

/** Past this many, the switcher offers a search box. */
const SEARCH_FROM = 8;

/**
 * Which dashboard is open, and the way to the others: the Sales cycle
 * dashboard Fennec ships and the built-in Sales overview first, then the
 * shared ones, then the viewer's own, then "New dashboard". Rendered by both dashboard pages rather than by a layout, so a
 * failure here can only ever cost the switcher (the pages catch it).
 */
export function DashboardSwitcher({
  current,
  currentName,
  items,
  templates,
  teamTemplates = [],
}: {
  /** The open dashboard's id; null on the built-in page. */
  current: string | null;
  currentName: string;
  items: SwitcherItem[];
  templates: Array<{ key: string; name: string }>;
  /** The dashboards saved as templates the viewer can see (Day 3, REP-02). */
  teamTemplates?: Array<{ id: string; name: string }>;
}) {
  const t = useTranslations("dashboards");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const needle = query.trim().toLowerCase();
  const shown = needle ? items.filter((d) => d.name.toLowerCase().includes(needle)) : items;
  const groups = [
    { label: t("shared"), rows: shown.filter((d) => !d.mine && !d.template) },
    { label: t("mine"), rows: shown.filter((d) => d.mine && !d.template) },
    { label: t("templates"), rows: shown.filter((d) => d.template) },
  ].filter((g) => g.rows.length > 0);
  const link = (href: string, label: string, active: boolean) => (
    <li key={href}>
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        className="block truncate rounded-md px-2 py-1.5 text-sm hover:bg-secondary aria-[current=page]:font-semibold aria-[current=page]:text-accent-700"
      >
        {label}
      </Link>
    </li>
  );
  return (
    <>
      <Popover>
        <PopoverTrigger className={buttonClass({ variant: "secondary" })} aria-label={t("switcherLabel", { name: currentName })}>
          <span className="max-w-56 truncate">{currentName}</span>
          <ChevronDown className="size-4" aria-hidden />
        </PopoverTrigger>
        <PopoverContent aria-label={t("switcherTitle")} className="w-72 max-w-[calc(100vw-2rem)] p-2">
          {items.length > SEARCH_FROM ? (
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("search")}
              aria-label={t("search")}
              className="mb-2"
              data-autofocus=""
            />
          ) : null}
          <nav aria-label={t("switcherTitle")} className="max-h-80 overflow-y-auto">
            <ul>
              {link(`/dashboard/${SALES_CYCLE}`, t("salesCycleDashboard"), current === SALES_CYCLE)}
              {link("/dashboard?view=overview", t("builtIn"), current === null)}
            </ul>
            {groups.map((group) => (
              <div key={group.label} className="mt-2">
                <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">{group.label}</p>
                <ul>
                  {group.rows.map((d) =>
                    d.canEdit || d.canDelete ? <ManagedRow key={`${d.id}:${d.name}`} item={d} current={d.id === current} /> : link(`/dashboard/${d.id}`, d.name, d.id === current),
                  )}
                </ul>
              </div>
            ))}
            {needle && shown.length === 0 ? <p className="px-2 py-1.5 text-sm text-muted-foreground">{t("noMatch")}</p> : null}
          </nav>
          <div className="mt-2 border-t border-border pt-2">
            <button
              type="button"
              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-medium text-accent-700 hover:bg-secondary"
              onClick={() => setCreating(true)}
            >
              <Plus className="size-4" aria-hidden />
              {t("newDashboard")}
            </button>
          </div>
        </PopoverContent>
      </Popover>
      <Dialog open={creating} onClose={() => setCreating(false)}>
        <ModalContent title={t("newDashboard")} closeLabel={t("close")} icon={<Plus />} record={null}>
          <NewDashboardForm templates={templates} teamTemplates={teamTemplates} copyOf={current} />
        </ModalContent>
      </Dialog>
    </>
  );
}

/**
 * A report the viewer may manage, with its own ⋯ (Corwin, 23 Oct: a template
 * deleted from the list in two clicks): Rename in place, and Delete.
 */
function ManagedRow({ item, current }: { item: SwitcherItem; current: boolean }) {
  const t = useTranslations("dashboards");
  const rename = useRename(item.id, item.name);
  const deleteAction = useDeleteAction();
  return (
    <li className="group flex items-center gap-1">
      {rename.renaming ? (
        rename.field("fx-input fx-input-sm min-w-0 flex-1")
      ) : (
        <Link
          href={`/dashboard/${item.id}`}
          aria-current={current ? "page" : undefined}
          className="block min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-sm hover:bg-secondary aria-[current=page]:font-semibold aria-[current=page]:text-accent-700"
        >
          {rename.shown}
        </Link>
      )}
      <RowActions
        size="xs"
        label={t("actionsFor", { name: rename.shown })}
        className="shrink-0"
        actions={[
          { label: t("rename"), hidden: !item.canEdit, run: rename.start },
          { ...deleteAction({ id: item.id, name: rename.shown, template: item.template }, current), hidden: !item.canDelete },
        ]}
      />
    </li>
  );
}

/** Blank with a name, a template (Fennec's or the team's), or a copy of the dashboard that is open. Opens the new one in edit mode. */
function NewDashboardForm({ templates, teamTemplates, copyOf }: {
  templates: Array<{ key: string; name: string }>;
  teamTemplates: Array<{ id: string; name: string }>;
  copyOf: string | null;
}) {
  const t = useTranslations("dashboards");
  const [state, action, pending] = useActionState<DashboardActionState, FormData>(createDashboardAction, {});
  return (
    <form action={action} className="space-y-4">
      <Field label={t("startFrom")}>
        <Select name="from" defaultValue="template:sales_overview">
          <option value="">{t("blank")}</option>
          <optgroup label={t("shippedTemplates")}>
            {templates.map((tpl) => (
              <option key={tpl.key} value={`template:${tpl.key}`}>
                {tpl.name}
              </option>
            ))}
          </optgroup>
          {/* A team's template is a dashboard, so it is created through the copy path. */}
          {teamTemplates.length > 0 ? (
            <optgroup label={t("teamTemplates")}>
              {teamTemplates.map((tpl) => (
                <option key={tpl.id} value={`copy:${tpl.id}`}>
                  {tpl.name}
                </option>
              ))}
            </optgroup>
          ) : null}
          {copyOf ? <option value={`copy:${copyOf}`}>{t("copyOfThis")}</option> : null}
        </Select>
      </Field>
      <Field label={t("name")} hint={t("nameHint")}>
        <Input name="name" maxLength={80} />
      </Field>
      <ModalFooter label={t("create")} pendingLabel={t("creating")} pending={pending} error={state.error} />
    </form>
  );
}

/** The built-in page's "Edit a copy": Sales overview as a dashboard of one's own, opened in edit mode. */
export function EditCopyButton() {
  const t = useTranslations("dashboards");
  const [state, action, pending] = useActionState<DashboardActionState, FormData>(createDashboardAction, {});
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="from" value="template:sales_overview" />
      <Button type="submit" variant="secondary" loading={pending} loadingLabel={t("creating")}>
        {t("editCopy")}
      </Button>
      {state.error ? (
        <span className="text-xs text-danger-600" role="alert">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}

