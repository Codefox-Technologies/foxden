"use client";

import { useTranslations } from "next-intl";
import { CsvImportDone, CsvImportWizard } from "@/components/csv-import";
import { RefusedRows } from "@/components/skipped-duplicates";
import type { TaskCsvField } from "@/modules/tasks/csv";
import { commitTaskCsvAction, previewTaskCsvAction, remapTaskCsvAction } from "./task-actions";

export function TaskImportWizard() {
  const t = useTranslations("tasks.import");
  const f = useTranslations("csvImport.fields");
  const fieldLabels: Record<TaskCsvField, string> = {
    title: t("fields.title"),
    body: t("fields.body"),
    dueAt: t("fields.dueAt"),
    owner: f("owner"),
    kind: t("fields.kind"),
    status: t("fields.status"),
    doneOn: t("fields.doneOn"),
    contactEmail: f("contactEmail"),
    contactName: f("contactName"),
    companyName: f("company"),
    dealTitle: f("opportunity"),
    skip: f("ignore"),
  };
  return (
    <CsvImportWizard
      fieldLabels={fieldLabels}
      previewAction={previewTaskCsvAction}
      remapAction={remapTaskCsvAction}
      commitAction={commitTaskCsvAction}
      exampleHref="/tasks-example.csv"
      guide={[
        { label: t("guide.columnsLabel"), text: t("guide.columns") },
        { label: t("guide.onLabel"), text: t("guide.on") },
        { label: t("guide.doneLabel"), text: t("guide.done") },
        { label: t("guide.matchingLabel"), text: t("guide.matching") },
      ]}
      columns={[
        { header: t("table.title"), primary: true, cell: (r) => r.title },
        { header: t("table.on"), cell: (r) => r.on || "—" },
        { header: t("table.due"), cell: (r) => r.due || "—" },
        { header: t("table.owner"), cell: (r) => r.owner || t("you") },
        { header: t("table.status"), cell: (r) => r.status || "—" },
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
          links={[{ href: "/tasks", label: t("viewList") }]}
        >
          <RefusedRows rows={res.refused} title={t("refusedTitle", { count: res.refused.length })} />
        </CsvImportDone>
      )}
    />
  );
}
