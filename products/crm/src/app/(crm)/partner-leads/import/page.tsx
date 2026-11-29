import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { CsvImportPage } from "@/components/csv-import";
import { PartnerLeadsImport } from "../partner-leads-import";

export const metadata = { title: "Import partnership leads" };

export default async function ImportPartnerLeadsPage() {
  await requireUser();
  const t = await getTranslations("partnerLeads");
  return (
    <CsvImportPage
      backHref="/partner-leads"
      backLabel={t("detail.breadcrumb")}
      title="Import partnership leads"
      description="Add many potential partners at once from a spreadsheet. Each row becomes a partnership lead owned by you."
    >
      <PartnerLeadsImport />
    </CsvImportPage>
  );
}
