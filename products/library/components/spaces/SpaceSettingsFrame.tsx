import type { ReactNode } from "react";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";
import type { SpaceView } from "@/lib/spaces/access";
import { PageHeader } from "@/packages/brand/react/feedback";
import { ArchivedBanner } from "./SpaceClosing";
import { SpaceSettingsTabs } from "./SpaceSettingsTabs";

/** The tabs of a space's People and settings, in their order, and the address each has under `/s/<slug>/settings`. */
export const SPACE_SETTINGS_TABS = [
  { id: "people", label: "People" },
  { id: "access", label: "Who can open it" },
  { id: "look", label: "Name and look" },
  { id: "behaviour", label: "How it works" },
  { id: "closing", label: "Archive or delete" },
] as const;
export type SpaceSettingsTab = (typeof SPACE_SETTINGS_TABS)[number]["id"];

/** Where each part of the old one-page settings lives now, by the anchor it had: an old link still lands on it. */
export const SPACE_SETTINGS_ANCHORS: Readonly<Record<string, SpaceSettingsTab>> = {
  "space-members": "people",
  "space-visibility": "access",
  "space-sharing": "access",
  "space-together": "access",
  "space-rooms": "access",
  "space-look": "look",
  "space-graph": "look",
  "space-type": "behaviour",
  "space-ai": "behaviour",
  "space-mirror": "behaviour",
  "space-ask": "behaviour",
  "space-search": "behaviour",
  "space-brain": "behaviour",
  "space-templates": "behaviour",
  "space-files": "behaviour",
};

/** How every tab saves, said once in its head: a switch or a choice at once, and a Save only beside what is typed. */
export const SAVES_AT_ONCE = "Changes save as you make them.";
export const MANAGERS_ONLY = "Only the people managing it change this.";

export const spaceSettingsHref = (slug: string, tab: SpaceSettingsTab) => `/s/${slug}/settings/${tab}`;

/** Whether this person sees the Archive or delete tab: the space's managers (by the right they hold), never for a personal space. */
export const closes = (space: Pick<SpaceView, "kind" | "heldRight">) => space.kind !== "personal" && space.heldRight === "manage";

/**
 * A space's People and settings (owner: one very long page, "yes tabs would be better"): one head, the
 * tabs under it, and the tab's own parts. Everyone who reads the space sees who is in it and how it works; only its
 * managers change anything, and the last tab, where it is archived or deleted, is theirs alone. An archived space
 * says so on every tab and is read only: its managers restore it first.
 *
 * Each tab is a short column of Settings' own cards (`SettingsCard`), and saves one way throughout: a switch or a
 * choice saves the moment it is changed and says so quietly (`SpaceSwitch`, `ChooseForm`), and only what is typed
 * (a name, an address, a limit) or put together before it is seen (its look) has a Save.
 */
export function SpaceSettingsFrame({ space, tab, description, userId, children }: { space: SpaceView; tab: SpaceSettingsTab; description: ReactNode; userId: string; children: ReactNode }) {
  const tabs = SPACE_SETTINGS_TABS.filter((t) => t.id !== "closing" || closes(space)).map((t) => ({ ...t, href: spaceSettingsHref(space.slug, t.id) }));
  const here = SPACE_SETTINGS_TABS.find((t) => t.id === tab)!;
  return (
    <div className="lib-page lib-wide lib-settings lib-space-settings">
      <Crumbs items={[{ label: space.name, href: `/s/${space.slug}` }, { label: "People and settings", href: spaceSettingsHref(space.slug, "people") }, { label: here.label }]} />
      <PageBand>
        <PageHeader
          title="People and settings"
          description={
            space.kind === "personal"
              ? space.ownerId === userId
                ? "Yours alone: nobody else can be added to it, and it stays private."
                : "An agent's private space, managed by the agent and the person who answers for it."
              : space.archivedAt && tab !== "closing"
                ? // Read only until it is restored, for its managers too: the head says so, not that somebody else changes it.
                  `${space.name} is archived, so its settings are shown as they stand. Restore it to change them.`
                : description
          }
        />
      </PageBand>
      <SpaceSettingsTabs tabs={tabs} current={tab} anchors={SPACE_SETTINGS_ANCHORS} />
      {space.archivedAt && tab !== "closing" && <ArchivedBanner spaceId={space.id} name={space.name} slug={space.slug} canRestore={closes(space)} where="settings" />}
      <div className="lib-space-settings-parts">{children}</div>
    </div>
  );
}
