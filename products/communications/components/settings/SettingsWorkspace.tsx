"use client";
import { createContext, use, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { StaffWorkspace } from "@/lib/client/types";
import { AppShell } from "../AppShell";
import { WorkspaceGate } from "../WorkspaceGate";
import { settingsIcon, settingsRows, type SettingsFacts, type SettingsSection } from "./sections";
import { StaffSettings } from "./StaffSettings";
import { UpdatesSettings } from "./UpdatesSettings";
import { HeadBand } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { SettingsMenu } from "@/packages/brand/react/Layouts";
import "./settings.css";

const Workspace = createContext<StaffWorkspace | null>(null);

export function SettingsWorkspace({ facts, children }: { facts: SettingsFacts; children: ReactNode }) {
  return <WorkspaceGate>{(workspace) => <SettingsSession workspace={workspace} facts={facts}>{children}</SettingsSession>}</WorkspaceGate>;
}

function SettingsSession({ workspace, facts, children }: { workspace: StaffWorkspace; facts: SettingsFacts; children: ReactNode }) {
  const peopleInAdmin = facts.inAdmin.people !== null;
  const nav = settingsRows({ ...facts, manage: workspace.user.role === "admin", opensAdmin: workspace.face?.owner === true, pathname: usePathname() }).map((group) => ({
    ...group,
    items: group.items.map((item) => ({ ...item, icon: <Icon name={settingsIcon(item["data-page"], peopleInAdmin)} /> })),
  }));
  return (
    <AppShell workspace={workspace}>
      <div className="page-scroll">
        <HeadBand>
          <PageHeader title="Settings" />
        </HeadBand>
        <div className="page">
          <div className="settings-area">
            {/* Every page is a manager's, so anyone else has no rows, no menu to open, and the page takes the column. */}
            <div className={nav.length > 0 ? "settings-frame" : undefined}>
              {nav.length > 0 && <SettingsMenu nav={nav} label="Settings" linkAs={Link} headingLevel={2} className="settings-menu" />}
              <div className="settings-panel">
                <Workspace value={workspace}>{children}</Workspace>
              </div>
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}

export function SettingsPanel({ section, adminUrl = null, statusInAdmin = false }: {
  section: SettingsSection;
  /** Codefox Admin's address while Admin manages the people (`STAFF_MANAGED_BY=admin`), else null. */
  adminUrl?: string | null;
  /** Admin also switches people off and on, so no Enable or Disable here (`centralStatusGovernance`). */
  statusInAdmin?: boolean;
}) {
  const workspace = use(Workspace);
  if (!workspace) return null;
  // Updates is only ever reached standalone: connected to Codefox Admin, its address leads there instead.
  return section === "updates" ? <UpdatesSettings workspace={workspace} /> : <StaffSettings workspace={workspace} adminUrl={adminUrl} statusInAdmin={statusInAdmin} />;
}
