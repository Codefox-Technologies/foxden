"use client";
import type { StaffWorkspace } from "@/lib/client/types";
import { UpdatesPanel } from "@/packages/brand/react/Updates";
import { SettingsScreen } from "./SettingsScreen";

/**
 * Settings > Updates is the suite's panel (packages/brand/react/Updates.tsx); Culpeo names its own words.
 *
 * Drawn only while Culpeo runs alone. Connected to Codefox Admin, Admin updates and restarts every product from
 * one page, so the tab is not in the strip and its address leads there (`app/settings/page.tsx`).
 */
export function UpdatesSettings({ workspace }: { workspace: StaffWorkspace }) {
  return (
    <SettingsScreen
      title="Updates"
      description="Which version this instance runs, whether a newer one is out, and how to move to it."
      managedBy="update this instance"
      admin={workspace.user.role === "admin"}
    >
      <UpdatesPanel app="communications" endpoint="/api/settings/updates" secretVar="UPDATER_SECRET" />
    </SettingsScreen>
  );
}
