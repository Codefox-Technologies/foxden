"use client";
import type { StaffWorkspace } from "@/lib/client/types";
import { UpdatesPanel } from "@/packages/brand/react/Updates";
import { SettingsScreen } from "./SettingsScreen";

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
