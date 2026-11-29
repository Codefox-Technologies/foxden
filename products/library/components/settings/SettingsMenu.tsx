import Link from "next/link";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import type { SettingsMenuGroup, SettingsPageId } from "@/lib/settings/pages";

/** Each page's mark, the same on the home index and in the side list. */
export const SETTINGS_ICONS: Record<SettingsPageId, IconName> = {
  account: "user-round",
  notifications: "bell",
  "ai-sessions": "bot",
  people: "users",
  company: "building-2",
  brand: "palette",
  "space-types": "shapes",
  templates: "layout-template",
  "room-types": "briefcase",
  search: "search",
  brain: "sparkles",
  connections: "cable",
  setup: "file-down",
  email: "mail",
  updates: "refresh-cw",
  server: "server",
};

function Rows({ groups, current }: { groups: readonly SettingsMenuGroup[]; current: SettingsPageId }) {
  return (
    <nav aria-label="Settings" className="fx-settings-nav">
      {groups.map((group) => (
        <div key={group.id} className="fx-settings-nav-group">
          <h2 className="fx-settings-nav-label">{group.label}</h2>
          {group.rows.map((row) => {
            const inner = (
              <>
                <span className="fx-layout-icon" aria-hidden>
                  <Icon name={SETTINGS_ICONS[row.id]} />
                </span>
                <span>{row.label}</span>
              </>
            );
            // What Foxden Admin manages leaves this app: a plain link, marked as going out.
            return row.inAdmin ? (
              <a key={row.id} href={row.href} className="fx-settings-nav-link" title={row.blurb}>
                {inner}
                <span className="fx-layout-icon lib-settings-out" aria-hidden>
                  <Icon name="arrow-up-right" size={14} />
                </span>
                <span className="fx-sr-only">, in Foxden Admin</span>
              </a>
            ) : (
              <Link key={row.id} href={row.href} className="fx-settings-nav-link" aria-current={row.id === current ? "page" : undefined} title={row.blurb}>
                {inner}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/**
 * Settings' menu beside every page (lib/settings/pages.ts): the suite's three parts as headed groups, in the den
 * library's settings nav (kit/layout.css), the page you are on marked. At desk width it is a side list that stays in
 * view; below it, one row naming the page you are on that opens the same list over the page.
 */
export function SettingsMenu({ groups, current }: { groups: readonly SettingsMenuGroup[]; current: SettingsPageId }) {
  const here = groups.flatMap((group) => group.rows).find((row) => row.id === current);
  return (
    <>
      <aside className="lib-settings-side">
        <Rows groups={groups} current={current} />
      </aside>
      <details className="fx-settings-mobile lib-settings-pick">
        <summary className="fx-settings-picker">
          <span className="fx-layout-icon" aria-hidden>
            <Icon name={SETTINGS_ICONS[current]} />
          </span>
          <span>{here?.label ?? "Settings"}</span>
          <Icon name="chevron-down" />
        </summary>
        <Rows groups={groups} current={current} />
      </details>
    </>
  );
}
