import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { db } from "@/db/client";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { customColumnLabels } from "@/modules/custom-fields/values";
import { CsvImportPage } from "@/components/csv-import";
import { DealImportWizard } from "./import-wizard";

export async function generateMetadata() {
  return { title: (await getTranslations("deals.import"))("metaTitle") };
}

export default async function DealsImportPage() {
  await requireUser();
  const t = await getTranslations("deals");
  return (
    <CsvImportPage backHref="/deals" backLabel={t("title")} title={t("import.title")} description={t("import.subtitle")}>
      <DealImportWizard customLabels={customColumnLabels(await activeCustomFields(db, "deal"))} />
    </CsvImportPage>
  );
}
