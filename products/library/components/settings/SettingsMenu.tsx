import Link from "next/link";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { SettingsMenu as LibrarySettingsMenu } from "@/packages/brand/react/Layouts";
import type { SettingsMenuGroup, SettingsPageId } from "@/lib/settings/pages";

const SETTINGS_ICONS: Record<SettingsPageId, IconName> = {
  account: "user-round",
  people: "users",
  company: "building-2",
  brand: "palette",
  "space-types": "shapes",
  ai: "sparkles",
  connections: "cable",
  updates: "refresh-cw",
  server: "server",
};

export function SettingsMenu({ groups, current }: { groups: readonly SettingsMenuGroup[]; current: SettingsPageId }) {
  const nav = groups.map((group) => ({
    group: group.label,
    items: group.rows.map((row) => ({
      href: row.href,
      label: row.label,
      title: row.blurb,
      icon: <Icon name={SETTINGS_ICONS[row.id]} />,
      inAdmin: row.inAdmin,
      current: !row.inAdmin && row.id === current,
    })),
  }));
  return <LibrarySettingsMenu nav={nav} label="Settings" linkAs={Link} headingLevel={2} className="lib-settings-side" />;
}
