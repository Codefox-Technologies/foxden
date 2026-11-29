import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { db } from "@/db/client";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { customColumnLabels } from "@/modules/custom-fields/values";
import { CsvImportPage } from "@/components/csv-import";
import { ImportWizard } from "./import-wizard";

export const metadata = { title: "Import companies" };

export default async function ImportPage() {
  await requireUser();
  const t = await getTranslations("companies");
  return (
    <CsvImportPage backHref="/companies" backLabel={t("detail.breadcrumb")} title={t("import.title")} description={t("import.subtitle")}>
      <ImportWizard customLabels={customColumnLabels(await activeCustomFields(db, "company"))} />
    </CsvImportPage>
  );
}
