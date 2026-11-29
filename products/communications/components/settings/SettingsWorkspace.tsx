"use client";
import { useSearchParams } from "next/navigation";
import type { StaffWorkspace } from "@/lib/client/types";
import { AppShell } from "../AppShell";
import { WorkspaceGate } from "../WorkspaceGate";
import { DataExport } from "./DataExport";
import { SettingsTabs, readTab, settingsTabId, type SettingsTab } from "./SettingsTabs";
import { SlackSettings } from "./SlackSettings";
import { StaffSettings } from "./StaffSettings";
import { UpdatesSettings } from "./UpdatesSettings";
import { WhatsAppSettings } from "./WhatsAppSettings";
import { WidgetSettings } from "./WidgetSettings";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import "./settings.css";

/**
 * Settings, as one screen. Five routes meant five documents, five workspace
 * fetches and five whole-page skeletons for what is one screen with five
 * sections; the workspace is fetched once here instead, and a section that is
 * still loading its own data draws its own `SkeletonCard` as it always did.
 *
 * The tab is a query (`/settings?tab=slack`), so it is linkable, survives a
 * reload and goes back with the Back button. The five old addresses are still
 * pages, each a 308 to its tab — they are in browser histories, in `docs/`,
 * and in the Slack cards this product posts (`lib/slack/render.ts`).
 *
 * The frame is one head band for the screen (canon §4.1) with the tab strip
 * under its head, then the selected tab's panel in the page column. Each tab
 * used to draw its own `PageHeader`, so the screen had six page heads and no
 * head band at all; a tab opens with a `SectionHead` now (`SettingsScreen`).
 */
type InAdmin = {
  /** Codefox Admin's address while Admin manages the people (`STAFF_MANAGED_BY=admin`), else null. */
  adminUrl: string | null;
  /** Admin also switches people off and on, so no Enable or Disable here (`centralStatusGovernance`). */
  statusInAdmin?: boolean;
  /** Admin is connected and runs the updates, so no Updates tab here. */
  updatesInAdmin?: boolean;
};

export function SettingsWorkspace({ adminUrl, statusInAdmin = false, updatesInAdmin = false }: InAdmin) {
  return <WorkspaceGate>{(workspace) => <SettingsSession workspace={workspace} adminUrl={adminUrl} statusInAdmin={statusInAdmin} updatesInAdmin={updatesInAdmin} />}</WorkspaceGate>;
}

function SettingsSession({ workspace, adminUrl, statusInAdmin, updatesInAdmin }: { workspace: StaffWorkspace } & Required<InAdmin>) {
  const whatsapp = workspace.connectors.includes("whatsapp");
  const tab = readTab(useSearchParams().get("tab"), updatesInAdmin, whatsapp);
  const inboxes = workspace.inboxes.length;
  return (
    <AppShell workspace={workspace}>
      <div className="page-scroll">
        <HeadBand>
          <PageHeader
            title="Settings"
            description={`How this instance answers: the website widget, ${whatsapp ? "the two connectors" : "Slack"}, ${adminUrl ? "which inboxes each person sees" : "who may use it"} and how to take your data out.`}
          />
          <ScopeLine icon={<Icon name="building-2" />} scope={workspace.organisationName}>
            {`· ${inboxes} ${inboxes === 1 ? "inbox" : "inboxes"} · you ${workspace.user.role === "admin" ? "can manage Culpeo" : "can use Culpeo; these settings are for people who can manage it"}`}
          </ScopeLine>
          {/* Under the head, not inside it: canon §4.4 orders the band title,
              sentence, then scope line, and a strip between the sentence and
              the scope line splits the one thing the head says. */}
          <SettingsTabs current={tab} peopleInAdmin={adminUrl !== null} updatesInAdmin={updatesInAdmin} whatsapp={whatsapp} />
        </HeadBand>
        <div className="page">
          <div role="tabpanel" aria-labelledby={settingsTabId(tab)} className="settings-panel">
            {panel(tab, workspace, adminUrl, statusInAdmin)}
          </div>
        </div>
      </div>
    </AppShell>
  );
}

/* `default` rather than a `widget` case: the tab is already narrowed to the
   five, and an unreachable throw would be the only other way to end this. */
function panel(tab: SettingsTab, workspace: StaffWorkspace, adminUrl: string | null, statusInAdmin: boolean) {
  switch (tab) {
    case "slack":
      return <SlackSettings workspace={workspace} />;
    case "whatsapp":
      return <WhatsAppSettings workspace={workspace} />;
    case "staff":
      return <StaffSettings workspace={workspace} adminUrl={adminUrl} statusInAdmin={statusInAdmin} />;
    case "data":
      return <DataExport workspace={workspace} />;
    // Only ever reached standalone: connected to Codefox Admin, `readTab` never answers with it.
    case "updates":
      return <UpdatesSettings workspace={workspace} />;
    default:
      return <WidgetSettings workspace={workspace} />;
  }
}
