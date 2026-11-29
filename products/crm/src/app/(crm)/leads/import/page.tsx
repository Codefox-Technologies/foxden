import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { CsvImportPage } from "@/components/csv-import";
import { LeadsImport } from "./leads-import";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("leads.import"))("metaTitle") };
}

export default async function ImportLeadsPage() {
  await requireUser();
  const t = await getTranslations("leads");
  return (
    <CsvImportPage backHref="/leads" backLabel={t("detail.breadcrumb")} title={t("import.title")} description={t("import.subtitle")}>
      <LeadsImport />
    </CsvImportPage>
  );
}
