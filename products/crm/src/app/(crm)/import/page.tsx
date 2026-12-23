import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { enumParam } from "@codefox/shared/list/params";
import { CsvImportPage } from "@/components/csv-import";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { customColumnLabels } from "@/modules/custom-fields/values";
import { listPriceLists } from "@/modules/products/service";
import type { PageKey } from "@/modules/settings/pages";
import { hiddenNow } from "../page-switch";
import { ProductImportWizard } from "./catalogue";
import { CompanyImportWizard } from "./companies";
import { ContactImportWizard } from "./contacts";
import { DealImportWizard } from "./deals";
import { LeadsImport } from "./leads";
import { NoteImportWizard } from "./notes";
import { PartnerLeadsImport } from "./partner-leads";
import { PartnersImport } from "./partners";
import { TaskImportWizard } from "./tasks";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  return { title: (await getTranslations("import"))("title") };
}

const TYPES = {
  leads: { page: "leads", back: "/leads" },
  contacts: { page: "contacts", back: "/contacts" },
  companies: { page: "companies", back: "/companies" },
  deals: { page: "deals", back: "/deals" },
  tasks: { page: "tasks", back: "/tasks" },
  notes: { page: "contacts", back: "/contacts" },
  partners: { page: "partners", back: "/partners" },
  partnerLeads: { page: "partners", back: "/partner-leads" },
  catalogue: { page: null, back: "/settings/catalogue" },
} as const satisfies Record<string, { page: PageKey | null; back: string }>;
type ImportType = keyof typeof TYPES;

export default async function ImportPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const user = await requireUser();
  const [t, hidden, params] = await Promise.all([getTranslations("import"), hiddenNow(), searchParams]);
  const offered = (Object.keys(TYPES) as ImportType[]).filter((key) => {
    const { page } = TYPES[key];
    return page ? !hidden.has(page) : user.role === "admin" && features.module("catalogue");
  });
  const type = enumParam(params.type, offered) ?? offered[0];
  if (!type) return null;
  const { back } = TYPES[type];

  return (
    <CsvImportPage backHref={back} backLabel={t(`types.${type}`)} title={t("title")} description={t(`lines.${type}`)}>
      <SegmentedLinks
        label={t("what")}
        value={type}
        options={offered.map((value) => ({ value, label: t(`types.${value}`) }))}
        href={(value) => `/import?type=${value}`}
        className="w-fit max-w-full overflow-x-auto"
      />
      <Importer key={type} type={type} />
    </CsvImportPage>
  );
}

async function Importer({ type }: { type: ImportType }): Promise<ReactNode> {
  const own = async (object: "contact" | "company" | "deal") => customColumnLabels(await activeCustomFields(db, object));
  switch (type) {
    case "leads":
      return <LeadsImport />;
    case "contacts":
      return <ContactImportWizard customLabels={await own("contact")} />;
    case "companies":
      return <CompanyImportWizard customLabels={await own("company")} />;
    case "deals":
      return <DealImportWizard customLabels={await own("deal")} />;
    case "tasks":
      return <TaskImportWizard />;
    case "notes":
      return <NoteImportWizard />;
    case "partners":
      return <PartnersImport />;
    case "partnerLeads":
      return <PartnerLeadsImport />;
    case "catalogue":
      return <ProductImportWizard priceLists={(await listPriceLists(db, {})).map(({ id, name, currency, isDefault }) => ({ id, name, currency, isDefault }))} />;
  }
}
