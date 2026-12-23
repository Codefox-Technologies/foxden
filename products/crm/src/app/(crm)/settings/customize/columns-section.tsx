import { ActionForm } from "@/components/action-form";
import { features, type OptionalModule } from "@/config/env";
import { db } from "@/db/client";
import { renameRecords } from "@/modules/leads/noun";
import { LIST_NAMES, columnLabel, columnsOf, columnsShown, hideable } from "@/modules/settings/columns";
import { getSettings } from "@/modules/settings/registry";
import { SaveRow, SettingsSection } from "../components";
import { setHiddenColumnsAction } from "../option-actions";

const LIST_TITLES: Record<string, string> = {
  leads: "Leads",
  contacts: "Contacts",
  companies: "Companies",
  deals: "Opportunities",
  partners: "Partners",
  partnerLeads: "Partnership leads",
};

const LIST_MODULE: Partial<Record<string, OptionalModule>> = { partners: "partners", partnerLeads: "partners" };

export async function ColumnsSection() {
  const settings = await getSettings(db);
  return (
    <SettingsSection
      id="columns"
      title="Columns"
      description="Which columns each list shows, for everybody. The records and the exports keep every column."
    >
      <ActionForm action={setHiddenColumnsAction} className="space-y-4">
        <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {LIST_NAMES.filter((list) => {
            const module = LIST_MODULE[list];
            return !module || features.module(module);
          }).map((list) => {
            const shows = columnsShown(settings.hiddenColumns, list);
            return (
              <fieldset key={list} className="rounded-xl border border-border p-3">
                <legend className="px-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                  {renameRecords(LIST_TITLES[list] ?? list, settings)}
                </legend>
                {/*
                 * Which lists this form drew. A fieldset is absent when its module is off, and the action must not read
                 * that as every box unticked.
                 */}
                <input type="hidden" name="list" value={list} />
                <div className="space-y-1.5">
                  {columnsOf(list).map((column) => (
                    <label
                      key={column}
                      className="flex items-center gap-2 text-sm text-muted-foreground has-checked:text-foreground"
                    >
                      <input
                        type="checkbox"
                        name="show"
                        value={`${list}.${column}`}
                        defaultChecked={!hideable(column) || shows(column)}
                        disabled={!hideable(column)}
                        className="size-4 accent-[var(--fx-accent-fill)]"
                      />
                      {renameRecords(columnLabel(list, column), settings)}
                      {hideable(column) ? null : (
                        <span className="text-xs text-muted-foreground/60">(always)</span>
                      )}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
        </div>
        <SaveRow />
      </ActionForm>
    </SettingsSection>
  );
}
