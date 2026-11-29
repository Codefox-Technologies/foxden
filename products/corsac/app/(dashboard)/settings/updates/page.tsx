import type { Metadata } from "next";
import { redirect } from "next/navigation";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { updatesInAdmin } from "@/lib/config/in-admin";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { UpdatesPanel } from "@/packages/brand/react/Updates";
import s from "../settings.module.css";

export const metadata: Metadata = { title: "Updates" };
export const dynamic = "force-dynamic";

/**
 * Settings > Updates: the suite's panel (packages/brand/react/Updates.tsx). Admin only, and only for a Corsac running
 * alone: connected to Codefox Admin, updates are shown there for every product, so this page leads to it.
 */
export default async function SettingsUpdatesPage() {
  await requireAdminPageUser();
  const inAdmin = updatesInAdmin();
  if (inAdmin) redirect(inAdmin);
  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader
          title="Updates"
          description="Which version this instance runs, whether a newer one is published, and how to update it."
        />
        <ScopeLine scope="This instance" />
      </HeadBand>
      <div className={s.body}>
        <UpdatesPanel app="corsac" endpoint="/api/settings/updates" secretVar="UPDATER_SECRET" />
      </div>
    </>
  );
}
