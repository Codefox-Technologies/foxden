import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { renameLead } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { ProspectPanel } from "./prospect-panel";
import { ProspectReadySetting, READY_WORDS } from "../../card-setting";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "Prospect (Lusha)" };

/** Find net-new leads by ICP profile from Lusha. Gated on Lusha being configured
 * — same fail-closed gate as the one-click enrich button. */
export default async function ProspectPage() {
  const user = await requireUser();
  if (!features.lusha()) notFound();
  const { leadNoun, prospectReadyWhen } = await getSettings(db);
  const t = await getTranslations("leads");
  return (
    <div className="mx-auto w-full max-w-[1360px] space-y-5">
      <HeadBand composition="workspace">
        <PageHeader
          back={{ href: "/leads", label: t("detail.breadcrumb") }}
          title="Prospect from Lusha"
          description={renameLead(
            "Search Lusha by ideal-customer profile, then import the people you pick as fresh, owned leads.",
            leadNoun,
          )}
        />
      </HeadBand>
      <ProspectPanel
        readyWords={READY_WORDS[prospectReadyWhen]!}
        editReady={user.role === "admin" ? <ProspectReadySetting rule={prospectReadyWhen} /> : undefined}
      />
    </div>
  );
}
