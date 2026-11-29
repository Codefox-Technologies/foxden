"use client";

import { useTranslations } from "next-intl";
import { COMPANY_CSV_FIELD_LABELS } from "@/modules/companies/csv-fields";
import { CsvImportDone, CsvImportWizard } from "@/components/csv-import";
import { RefusedRows } from "@/components/skipped-duplicates";
import type { CustomColumn } from "@/modules/custom-fields/values";
import {
  commitCompanyCsvAction,
  previewCompanyCsvAction,
  remapCompanyCsvAction,
} from "../actions";

/** `customLabels`: the companies' own fields, offered under "Imports as" before "ignore" (Corwin). */
export function ImportWizard({ customLabels }: { customLabels: Record<CustomColumn, string> }) {
  const t = useTranslations("companies.import");
  const { skip, ...builtin } = COMPANY_CSV_FIELD_LABELS;
  return (
    <CsvImportWizard
      fieldLabels={{ ...builtin, ...customLabels, skip }}
      previewAction={previewCompanyCsvAction}
      remapAction={remapCompanyCsvAction}
      commitAction={commitCompanyCsvAction}
      exampleHref="/companies-example.csv"
      guide={[
        { label: t("guide.columnsLabel"), text: t("guide.columns") },
        { label: t("guide.matchingLabel"), text: t("guide.matching") },
      ]}
      columns={[
        { header: t("tableHeaders.name"), primary: true, cell: (r) => r.input.name },
        { header: t("tableHeaders.website"), cell: (r) => r.input.website ?? "—" },
        { header: t("tableHeaders.phone"), cell: (r) => r.input.phone ?? "—" },
      ]}
      knownLabel={(r) => (r.willMergeWith ? t("mergeInto", { name: r.willMergeWith.name }) : null)}
      knownTitle={t("known")}
      done={(res) => (
        <CsvImportDone
          counts={[
            { label: t("count.created"), value: res.created },
            { label: t("count.merged"), value: res.merged },
            { label: t("count.skipped"), value: res.skipped, tone: "warning" },
          ]}
          links={[{ href: "/companies", label: t("viewCompanies") }]}
        >
          <RefusedRows rows={res.refused} />
        </CsvImportDone>
      )}
    />
  );
}
