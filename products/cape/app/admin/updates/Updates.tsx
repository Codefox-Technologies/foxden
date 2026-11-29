"use client";
import AdminPage from "../AdminPage";
import { UpdatesPanel } from "@/packages/brand/react/Updates";

/**
 * Settings → Updates: the suite's panel (packages/brand/react/Updates.tsx) against `/api/admin/updates`. Cape names its
 * own words: an update restarts the call engine, and a call in progress is the thing a restart costs. Drawn only by a
 * Cape running alone: connected to Codefox Admin, this section's page sends the person to Admin (`page.tsx`).
 */
export default function Updates() {
  return <AdminPage title="Updates" description="Which version this install runs, whether a newer one is out, and how to move to it.">
    <UpdatesPanel app="cape" endpoint="/api/admin/updates" secretVar="UPDATER_SECRET"
      restartWarning="An update restarts the call engine and can end a call in progress. Update when nobody is on a call." />
  </AdminPage>;
}
