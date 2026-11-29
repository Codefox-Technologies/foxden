import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { CsvImportPage } from "@/components/csv-import";
import { PartnersImport } from "../partners-import";

export const metadata = { title: "Import partners" };

export default async function ImportPartnersPage() {
  await requireUser();
  const t = await getTranslations("partners");
  return (
    <CsvImportPage
      backHref="/partners"
      backLabel={t("detail.breadcrumb")}
      title="Import partners"
      description="Add many partners at once from a spreadsheet. Terms and the signed agreement can be edited on each partner afterwards."
    >
      <PartnersImport />
    </CsvImportPage>
  );
}
