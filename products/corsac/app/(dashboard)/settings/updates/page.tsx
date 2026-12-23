import type { Metadata } from "next";
import { redirect } from "next/navigation";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { updatesInAdmin } from "@/lib/config/in-admin";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import { UpdatesPanel } from "@/packages/brand/react/Updates";
import s from "../settings.module.css";

export const metadata: Metadata = { title: "Updates" };
export const dynamic = "force-dynamic";

/** Only for a Corsac running alone: connected to Admin, this page leads there. */
export default async function SettingsUpdatesPage() {
  await requireAdminPageUser();
  const inAdmin = updatesInAdmin();
  if (inAdmin) redirect(inAdmin);
  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader title="Updates" />
      </HeadBand>
      <div className={s.body}>
        <UpdatesPanel app="corsac" endpoint="/api/settings/updates" secretVar="UPDATER_SECRET" />
      </div>
    </>
  );
}
