"use client";

import { useTranslations } from "next-intl";
import { CsvImportDone, CsvImportWizard } from "@/components/csv-import";
import { RefusedRows } from "@/components/skipped-duplicates";
import type { CustomColumn } from "@/modules/custom-fields/values";
import type { DealCsvField } from "@/modules/deals/csv";
import { commitDealCsvAction, previewDealCsvAction, remapDealCsvAction } from "./actions";

/** `customLabels`: the opportunities' own fields, offered under "Imports as" before "ignore". */
export function DealImportWizard({ customLabels }: { customLabels: Record<CustomColumn, string> }) {
  const t = useTranslations("deals.import");
  const f = useTranslations("csvImport.fields");
  const fieldLabels: Record<DealCsvField | CustomColumn, string> = {
    title: t("fields.title"),
    pipeline: t("fields.pipeline"),
    stage: t("fields.stage"),
    owner: f("owner"),
    value: t("fields.value"),
    currency: t("fields.currency"),
    expectedClose: t("fields.expectedClose"),
    openedOn: t("fields.openedOn"),
    closedOn: t("fields.closedOn"),
    lostReason: t("fields.lostReason"),
    location: f("region"),
    fullName: f("contactName"),
    firstName: f("contactFirstName"),
    lastName: f("contactLastName"),
    email: f("contactEmail"),
    phone: f("contactPhone"),
    companyName: f("company"),
    ...customLabels,
    skip: f("ignore"),
  };
  return (
    <CsvImportWizard
      fieldLabels={fieldLabels}
      previewAction={previewDealCsvAction}
      remapAction={remapDealCsvAction}
      commitAction={commitDealCsvAction}
      exampleHref="/deals-example.csv"
      guide={[
        { label: t("guide.columnsLabel"), text: t("guide.columns") },
        { label: t("guide.stagesLabel"), text: t("guide.stages") },
        { label: t("guide.closedLabel"), text: t("guide.closed") },
        { label: t("guide.matchingLabel"), text: t("guide.matching") },
      ]}
      columns={[
        { header: t("table.title"), primary: true, cell: (r) => r.title },
        { header: t("table.stage"), cell: (r) => r.stage || "—" },
        { header: t("table.contact"), cell: (r) => r.contact || "—" },
        { header: t("table.company"), cell: (r) => r.company || "—" },
        { header: t("table.value"), cell: (r) => r.value || "—" },
      ]}
      knownLabel={(r) => r.known}
      knownTitle={t("known")}
      knownSkipped
      done={(res) => (
        <CsvImportDone
          counts={[
            { label: t("count.created"), value: res.created },
            { label: t("count.duplicates"), value: res.duplicates.length, tone: "warning" as const },
            { label: t("count.refused"), value: res.refused.length, tone: "warning" as const },
          ]}
          links={[{ href: "/deals", label: t("viewList") }]}
        >
          <RefusedRows rows={res.refused} title={t("refusedTitle", { count: res.refused.length })} />
        </CsvImportDone>
      )}
    />
  );
}
