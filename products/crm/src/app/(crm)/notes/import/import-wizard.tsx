"use client";

import { useTranslations } from "next-intl";
import { CsvImportDone, CsvImportWizard } from "@/components/csv-import";
import { RefusedRows } from "@/components/skipped-duplicates";
import type { NoteCsvField } from "@/modules/activities/notes-csv";
import { commitNoteCsvAction, previewNoteCsvAction, remapNoteCsvAction } from "./actions";

/** `listHref`/`listLabel`: the list this import was opened from, where its result links back to. */
export function NoteImportWizard({ listHref, listLabel }: { listHref: string; listLabel: string }) {
  const t = useTranslations("timeline.import");
  const f = useTranslations("csvImport.fields");
  const fieldLabels: Record<NoteCsvField, string> = {
    date: t("fields.date"),
    title: t("fields.title"),
    body: t("fields.body"),
    contactEmail: f("contactEmail"),
    contactName: f("contactName"),
    companyName: f("company"),
    dealTitle: f("opportunity"),
    skip: f("ignore"),
  };
  return (
    <CsvImportWizard
      fieldLabels={fieldLabels}
      previewAction={previewNoteCsvAction}
      remapAction={remapNoteCsvAction}
      commitAction={commitNoteCsvAction}
      exampleHref="/notes-example.csv"
      guide={[
        { label: t("guide.columnsLabel"), text: t("guide.columns") },
        { label: t("guide.onLabel"), text: t("guide.on") },
        { label: t("guide.matchingLabel"), text: t("guide.matching") },
      ]}
      columns={[
        { header: t("table.note"), primary: true, cell: (r) => r.note },
        { header: t("table.on"), cell: (r) => r.on || "—" },
        { header: t("table.date"), cell: (r) => r.date || "—" },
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
          links={[{ href: listHref, label: t("viewList", { list: listLabel }) }]}
        >
          <RefusedRows rows={res.refused} title={t("refusedTitle", { count: res.refused.length })} />
        </CsvImportDone>
      )}
    />
  );
}
