import type { ReactNode } from "react";
import { PageHeader } from "@/packages/brand/react/feedback";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { SETTINGS_HOME, settingsMenu, settingsPage, type SettingsPageId } from "@/lib/settings/pages";
import { currentUser } from "@/lib/auth/cookies";
import { accountInAdmin } from "@/lib/settings/account";
import { opensAdmin, profileUrl, serverSetupUrl } from "@/lib/settings/workspace";
import { SettingsMenu } from "./SettingsMenu";

/**
 * The menu only decides what is offered: each page still asks for its person itself, and a manager's page
 * answers anyone else as if it were not there (`requireAdminPageUser`).
 */
export async function SettingsFrame({ page, manage, description, actions, children }: {
  page: Exclude<SettingsPageId, "server">;
  manage: boolean;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const here = settingsPage(page);
  // The page asked for its person already; the menu asks only whether they can open Admin, and where their account is.
  const user = await currentUser();
  const groups = settingsMenu({ manage, inAdmin: settingsInAdmin(), serverUrl: serverSetupUrl(), profileUrl: user && accountInAdmin(user) ? profileUrl() : null, opensAdmin: manage && user ? await opensAdmin(user) : false });
  return (
    <div className="lib-page lib-settings">
      <Crumbs items={[{ label: "Settings", href: SETTINGS_HOME }, { label: here.label }]} />
      <PageBand>
        <PageHeader title={here.label} description={description ?? here.blurb} actions={actions} />
      </PageBand>
      <div className="lib-settings-layout">
        <SettingsMenu groups={groups} current={page} />
        <div className="lib-settings-content">{children}</div>
      </div>
    </div>
  );
}
