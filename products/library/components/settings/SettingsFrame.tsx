import type { ReactNode } from "react";
import { PageHeader } from "@/packages/brand/react/feedback";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { SETTINGS_HOME, settingsMenu, settingsPage, type SettingsPageId } from "@/lib/settings/pages";
import { currentUser } from "@/lib/auth/cookies";
import { opensAdmin, serverSetupUrl } from "@/lib/settings/workspace";
import { SettingsMenu } from "./SettingsMenu";

/**
 * One page of Settings (den canon v9, 4.1): its own name as the head, the sentence that says its one job, and the
 * menu of every page this person has beside it (`SettingsMenu`). Which pages those are, and what each is called, is
 * `lib/settings/pages.ts`: the suite's three parts (You, Workspace, Server), a person who can use Library seeing
 * their own, a person who can manage it seeing all three.
 *
 * Each page still asks for its person itself, and a manager's page answers anyone else as if it were not there
 * (`requireAdminPageUser`); the menu only decides what is offered.
 */
export async function SettingsFrame({ page, manage, description, crumb, actions, children }: {
  page: Exclude<SettingsPageId, "server">;
  /** Whether this person can manage Library, so the menu offers the Workspace and Server parts. */
  manage: boolean;
  /** The head's sentence, where this page says more than its one line in the menu. */
  description?: ReactNode;
  /** A screen under this page (one space type, one AI session): the page becomes a step back, and this is the head. */
  crumb?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const here = settingsPage(page);
  // The page asked for its person already; the menu asks only whether they can open Admin.
  const user = manage ? await currentUser() : null;
  const groups = settingsMenu({ manage, inAdmin: settingsInAdmin(), serverUrl: serverSetupUrl(), opensAdmin: user ? await opensAdmin(user) : false });
  return (
    <div className="lib-page lib-settings">
      <Crumbs items={[{ label: "Settings", href: SETTINGS_HOME }, crumb ? { label: here.label, href: here.href } : { label: here.label }, ...(crumb ? [{ label: crumb }] : [])]} />
      <PageBand>
        <PageHeader title={crumb ?? here.label} description={description ?? here.blurb} actions={actions} />
      </PageBand>
      <div className="lib-settings-layout">
        <SettingsMenu groups={groups} current={page} />
        <div className="lib-settings-content">{children}</div>
      </div>
    </div>
  );
}
