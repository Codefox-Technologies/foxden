import { asc, isNull } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { brands, pipelines, users } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { CampaignForm } from "../campaign-form";
import { features } from "@/config/env";
import { latestSignalPacks } from "@/modules/acquisition/service";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "New campaign" };

export default async function NewCampaignPage() {
  const [, t, brandRows, pipelineRows, userRows, starterPacks] = await Promise.all([
    requireAdmin(),
    getTranslations("acquisition.campaigns"),
    db.select().from(brands).orderBy(asc(brands.name)),
    db.select().from(pipelines).where(isNull(pipelines.archivedAt)).orderBy(asc(pipelines.position)),
    db.select().from(users).orderBy(asc(users.name)),
    latestSignalPacks(db),
  ]);

  return (
    // A form page's shape (the imports'): the way back, the one-line head,
    // then the form's steps as cards in a column a form reads well at.
    <div className="mx-auto w-full max-w-5xl space-y-5">
      <HeadBand composition="workspace">
        <PageHeader
          back={{ href: "/acquisition/campaigns", label: t("backToCampaigns") }}
          title={t("newCampaign").replace(/^\+\s*/, "")}
          description={t("subtitle")}
        />
      </HeadBand>
      {/* A campaign's owner takes every prospect it ingests, so offering a
          leaver here strands an ongoing stream, not one record. */}
      <CampaignForm acceptWords={{ label: t("acceptAs"), hint: t("acceptAsHint"), lead: t("acceptAsLead"), deal: t("acceptAsDeal") }} enabledSources={features.enabledAcquisitionSources()} starterPacks={starterPacks} brands={brandRows} pipelines={pipelineRows} users={userRows.filter((user) => !user.disabledAt && user.kind === "person")} />
    </div>
  );
}
