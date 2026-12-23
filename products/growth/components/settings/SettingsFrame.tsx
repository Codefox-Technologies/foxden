import "./settings.css";
import type { ReactNode } from "react";
import NextLink from "next/link";
import { Icon } from "@/packages/brand/react/icons";
import { SettingsLayout } from "@/packages/brand/react/Layouts";
import { PageHead } from "@/components/shell/PageHead";
import { RoutedLinks } from "@/components/shell/RoutedLinks";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { SETTINGS_PAGES, settingsMenu, type SettingsMenuGroup, type SettingsPageId } from "@/lib/settings/pages";
import { opensAdmin, profileUrl, serverSetupUrl } from "@/lib/settings/workspace";

/** The menu this person is shown (`lib/settings/pages.ts`), read once per page. */
async function menuFor(user: User): Promise<SettingsMenuGroup[]> {
  const manage = canManage(user);
  return settingsMenu({
    manage,
    inAdmin: settingsInAdmin(),
    serverUrl: serverSetupUrl(),
    profileUrl: profileUrl(),
    // Only someone who manages Growth is offered a row into Admin's console, and only if they can open it.
    opensAdmin: manage ? await opensAdmin(user) : false,
  });
}

/** A settings page's own name, its `h1` (the UI pass: every page head names its page, Settings too). */
export const settingsTitle = (current: SettingsPageId | null, title?: string): string => title ?? SETTINGS_PAGES.find((p) => p.id === current)?.label ?? "Settings";

/**
 * One page of Settings: Growth's page head with the page's own name as its title (a record under a page, `title`, has
 * the way back to that page in the eyebrow), then the library's settings frame
 * (`SettingsLayout`): the suite's three parts (You, Workspace, Server) as the side list, the page you are on marked,
 * and the page itself beside it. A record's own actions (`actions`) stand in the head beside its name. Each page still asks for its person itself; the menu only decides what is offered.
 */
export async function SettingsFrame({ user, current, title, actions, children }: { user: User; current: SettingsPageId | null; title?: string; actions?: ReactNode; children: ReactNode }) {
  const groups = await menuFor(user);
  const page = SETTINGS_PAGES.find((p) => p.id === current);
  const nav = groups.map((group) => ({
    group: group.label,
    items: group.rows.map((row) => ({
      href: row.href,
      label: row.label,
      // Each row wears its page's own mark; the menu adds the way-out mark to a row that leads to Admin.
      icon: <Icon name={row.icon} />,
      inAdmin: row.inAdmin,
      current: row.id === current,
      title: row.blurb,
    })),
  }));
  const name = settingsTitle(current, title);
  const trail =
    title && page ? (
      <span className="growth-trail">
        <NextLink href={page.href}>{page.label}</NextLink>
      </span>
    ) : (
      false
    );
  return (
    <>
      <PageHead title={name} eyebrow={trail} actions={actions} />
      <RoutedLinks className="growth-body" ahead={nav.flatMap((g) => g.items.filter((i) => !i.current && i.href.startsWith("/settings")).map((i) => i.href))}>
        <SettingsLayout title="Settings" titleInHead nav={nav} className="growth-settings">
          {children}
        </SettingsLayout>
      </RoutedLinks>
    </>
  );
}
