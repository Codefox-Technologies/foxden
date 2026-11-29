"use client";

import { useTranslations } from "next-intl";
import { CsvImportDone, CsvOneStepImport } from "@/components/csv-import";
import { RefusedRows, SkippedDuplicates } from "@/components/skipped-duplicates";
import type { SkippedDuplicate } from "@/modules/contacts/dedup";
import type { RefusedRow } from "@/modules/capture/csv";
import { importLeadsAction, type LeadActionState } from "../actions";

type State = LeadActionState & {
  created?: number;
  merged?: number;
  skipped?: number;
  skippedDuplicates?: SkippedDuplicate[];
  refused?: RefusedRow[];
  filled?: number;
};

/** Mass-import leads from a CSV. Upload → auto-map → commit, one step. */
export function LeadsImport() {
  const t = useTranslations("leads.import");
  return (
    <CsvOneStepImport<State>
      action={importLeadsAction}
      exampleHref="/leads-example.csv"
      // PLAT-17 (Corwin): picked before the file, since choosing one imports it.
      options={
        <fieldset className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <legend className="mb-1 text-xs text-muted-foreground">{t("onDuplicate")}</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="onDuplicate" value="skip" defaultChecked />
            {t("onDuplicateSkip")}
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="onDuplicate" value="fill_blanks" />
            {t("onDuplicateFill")}
          </label>
        </fieldset>
      }
      guide={[
        { label: t("guide.columnsLabel"), text: t("guide.columns") },
        { label: t("guide.matchingLabel"), text: t("guide.matching") },
        { label: t("guide.sourcesLabel"), text: t("guide.sources") },
      ]}
      done={(state) => {
        const duplicates = state.skippedDuplicates ?? [];
        const refused = state.refused ?? [];
        const skipped = state.skipped ?? 0;
        const merged = state.merged ?? 0;
        return (
          <CsvImportDone
            counts={[
              { label: t("count.created"), value: state.created },
              // Leads import refuses a person already held, so nothing merges
              // today; the count stays visible if a row ever does.
              ...(merged > 0 ? [{ label: t("count.merged"), value: merged }] : []),
              { label: t("count.duplicates"), value: duplicates.length, tone: "warning" as const },
              ...(state.filled ? [{ label: t("count.filled"), value: state.filled, within: true }] : []),
              ...(refused.length > 0 ? [{ label: "Missing a required field", value: refused.length, tone: "warning" as const }] : []),
              { label: t("count.unreadable"), value: skipped - duplicates.length - refused.length, tone: "warning" as const },
            ]}
            links={[
              { href: "/leads?source=import", label: t("viewImported") },
            ]}
          >
            {duplicates.length > 0 ? <SkippedDuplicates rows={duplicates} /> : null}
            <RefusedRows rows={refused} />
          </CsvImportDone>
        );
      }}
    />
  );
}
