"use client";
import AdminPage from "../AdminPage";
import { UpdatesPanel } from "@/packages/brand/react/Updates";
import { SETTINGS_PAGE_NAMES } from "@codefox/shared/access";
import { PHONE } from "@/lib/place-names";

export default function Updates() {
  return <AdminPage title={SETTINGS_PAGE_NAMES.updates} description={`Which version of ${PHONE} this server runs, whether a newer one is out, and how to update to it.`}>
    <UpdatesPanel app="cape" endpoint="/api/admin/updates" secretVar="UPDATER_SECRET"
      restartWarning={`Updating restarts ${PHONE}, which can end a call in progress. Update when nobody is on a call.`} />
  </AdminPage>;
}
