"use client";
import { UpdatesPanel as SuiteUpdatesPanel } from "@brand/react/Updates";

export function UpdatesPanel() {
  return (
    <SuiteUpdatesPanel app="recall"
      secretVar="ARCTIC_UPDATER_SECRET"
      checkOffVar="ARCTIC_UPDATE_CHECK"
      restartWarning="A restart drops the notetaker from any call in progress."
    />
  );
}
