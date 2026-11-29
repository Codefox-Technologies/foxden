import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { CsvImportPage } from "@/components/csv-import";
import { TaskImportWizard } from "./import-wizard";

export async function generateMetadata() {
  return { title: (await getTranslations("tasks.import"))("metaTitle") };
}

export default async function TasksImportPage() {
  await requireUser();
  const t = await getTranslations("tasks");
  return (
    <CsvImportPage backHref="/tasks" backLabel={t("title")} title={t("import.title")} description={t("import.subtitle")}>
      <TaskImportWizard />
    </CsvImportPage>
  );
}
