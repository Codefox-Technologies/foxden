import { notFound } from "next/navigation";
import { asc, isNull } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { brands, pipelines, users } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { currentCampaignRevision, getCampaign } from "@/modules/acquisition/repository";
import { CampaignForm } from "../../campaign-form";
import { features } from "@/config/env";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit campaign" };

export default async function EditCampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [, t, campaign, brandRows, pipelineRows, userRows] = await Promise.all([
    requireAdmin(),
    getTranslations("acquisition.campaigns"),
    getCampaign(db, id),
    db.select().from(brands).orderBy(asc(brands.name)),
    db.select().from(pipelines).where(isNull(pipelines.archivedAt)).orderBy(asc(pipelines.position)),
    db.select().from(users).orderBy(asc(users.name)),
  ]);
  if (!campaign) notFound();
  const revision = await currentCampaignRevision(db, id);

  return (
    // A form page's shape (the imports'): the way back, the one-line head,
    // then the form's steps as cards in a column a form reads well at.
    <div className="mx-auto w-full max-w-5xl space-y-5">
      <HeadBand composition="workspace">
        <PageHeader
          back={{ href: "/acquisition/campaigns", label: t("backToCampaigns") }}
          title={t("editCampaign")}
          description={campaign.name}
        />
      </HeadBand>
      {/* Leavers out of the picker, but whoever owns this campaign today stays
          in it — otherwise editing anything else here silently reassigns it. */}
      <CampaignForm acceptWords={{ label: t("acceptAs"), hint: t("acceptAsHint"), lead: t("acceptAsLead"), deal: t("acceptAsDeal") }} enabledSources={features.enabledAcquisitionSources()} campaign={campaign} revision={revision} brands={brandRows} pipelines={pipelineRows} users={userRows.filter((user) => (!user.disabledAt && user.kind === "person") || user.id === campaign.defaultOwnerId)} />
    </div>
  );
}
