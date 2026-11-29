"use client";

import { useTranslations } from "next-intl";
import { CSV_FIELD_LABELS } from "@/modules/capture/csv-fields";
import { CsvImportDone, CsvImportWizard } from "@/components/csv-import";
import { RefusedRows, SkippedDuplicates } from "@/components/skipped-duplicates";
import type { CustomColumn } from "@/modules/custom-fields/values";
import { commitCsvAction, previewCsvAction, remapCsvAction } from "../actions";

/** `customLabels`: the contacts' own fields, offered under "Imports as" before "ignore" (Corwin). */
export function ImportWizard({ customLabels }: { customLabels: Record<CustomColumn, string> }) {
  const t = useTranslations("contacts.import");
  // The one label naming the record, from the catalogue, which is already in
  // this instance's word for a lead.
  const tn = useTranslations("leads.new");
  const { skip, ...builtin } = CSV_FIELD_LABELS;
  return (
    <CsvImportWizard
      fieldLabels={{ ...builtin, leadSource: tn("leadSource"), ...customLabels, skip }}
      previewAction={previewCsvAction}
      remapAction={remapCsvAction}
      commitAction={commitCsvAction}
      exampleHref="/contacts-example.csv"
      guide={[
        { label: t("guide.columnsLabel"), text: t("guide.columns") },
        { label: t("guide.matchingLabel"), text: t("guide.matching") },
        { label: t("guide.whereLabel"), text: t("guide.where") },
      ]}
      columns={[
        {
          header: t("tableHeaders.name"),
          primary: true,
          cell: (r) => `${r.input.firstName} ${r.input.lastName ?? ""}`,
        },
        { header: t("tableHeaders.email"), cell: (r) => r.input.email ?? "—" },
        { header: t("tableHeaders.phone"), cell: (r) => r.input.phone ?? "—" },
        { header: t("tableHeaders.company"), cell: (r) => r.input.companyName ?? "—" },
        { header: t("tableHeaders.doNotCall"), cell: (r) => (r.input.doNotCall ? t("doNotCallYes") : "—") },
      ]}
      // The commit refuses a person already held (onDuplicate "reject"), so a
      // row the preview matches is skipped, not merged.
      knownLabel={(r) => (r.willMergeWith ? t("knownAs", { name: r.willMergeWith.name }) : null)}
      knownTitle={t("known")}
      knownSkipped
      done={(res) => {
        const merged = res.merged;
        return (
          <CsvImportDone
            counts={[
              { label: t("count.created"), value: res.created },
              ...(merged > 0 ? [{ label: t("count.merged"), value: merged }] : []),
              { label: t("count.duplicates"), value: res.skippedDuplicates.length, tone: "warning" as const },
              ...(res.refused.length > 0 ? [{ label: "Missing a required field", value: res.refused.length, tone: "warning" as const }] : []),
              { label: t("count.unreadable"), value: res.skipped - res.skippedDuplicates.length - res.refused.length, tone: "warning" as const },
            ]}
            // Everyone, not the default "on an opportunity": an imported person has none yet, and that list hid them all.
            links={[{ href: "/contacts?people=everyone", label: t("viewContacts") }]}
          >
            {res.skippedDuplicates.length > 0 ? <SkippedDuplicates rows={res.skippedDuplicates} /> : null}
            <RefusedRows rows={res.refused} />
          </CsvImportDone>
        );
      }}
    />
  );
}
