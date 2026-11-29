import { ArrowLeft, Upload } from "lucide-react";
import { LinkButton } from "@/components/ui";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { listPriceLists } from "@/modules/products/service";
import { SettingsPageHeader } from "../../components";
import { ProductImportWizard } from "./import-wizard";
import { SETTINGS_HEADS } from "../../heads";

export const dynamic = "force-dynamic";

export default async function ProductImportPage() {
  await requireAdmin();
  const lists = await listPriceLists(db, {});

  return (
    <div>
      <SettingsPageHeader
        icon={Upload}
        title={SETTINGS_HEADS.catalogueImport.title}
        description={SETTINGS_HEADS.catalogueImport.description}
        actions={
          <LinkButton href="/settings/catalogue" size="sm">
            <ArrowLeft className="size-3.5" aria-hidden />
            Back to the catalogue
          </LinkButton>
        }
      />
      <ProductImportWizard
        priceLists={lists.map((l) => ({
          id: l.id,
          name: l.name,
          currency: l.currency,
          isDefault: l.isDefault,
        }))}
      />
    </div>
  );
}
