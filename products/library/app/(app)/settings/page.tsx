import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { OWNER_CHIP, ROLE_COPY } from "@codefox/shared/access";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { recentSessions } from "@/lib/ai-sessions/read";
import { AI_OFF_UNTIL_KEY, aiReady } from "@/lib/ai/status";
import { BRAIN_CAPABILITIES, CAPABILITIES, orgSwitches } from "@/lib/brain/settings";
import { email, togetherSettings } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { noticeSettingsOf } from "@/lib/notifications/choices";
import { DIGEST_WORDS } from "@/lib/notifications/words";
import { listPeople } from "@/lib/people/people";
import { brandOf } from "@/lib/render/brand";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { settingsMenu, type SettingsPageId } from "@/lib/settings/pages";
import { accountFace, profileUrl, serverSetupUrl, workspaceProfile } from "@/lib/settings/workspace";
import { offeredRoomTypes } from "@/lib/rooms/room-types";
import { listSpaceTypes } from "@/lib/spaces/types";
import { askOn } from "@/lib/suite/settings";
import { organisationTemplates } from "@/lib/templates/list";
import { listWatching } from "@/lib/watches/read";
import { PageBand } from "@/components/shell/PageBand";
import { SETTINGS_ICONS } from "@/components/settings/SettingsMenu";
import { Person } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { hueFor } from "@/packages/brand/react/person-hues";

export const metadata: Metadata = { title: "Settings" };

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** "Ada", "Ada and Cal", "Ada, Cal and Bea": every name, since a member asks one of them by name. */
const everyName = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? ""));

/**
 * Settings' home: every page this person has, as one index under the suite's three parts (You, Workspace, Server;
 * `lib/settings/pages.ts`), each row with its one job and how it stands now, so most visits end here or one press
 * on. A person who can use Library sees what is theirs, whole; a person who can manage it sees all three parts.
 * What Foxden Admin manages is a row that leads there. Each page asks for its person again itself.
 */
export default async function SettingsHomePage() {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const manage = user.role === "admin";
  const db = getDb();
  // How each page stands now, said at the end of its row. A page with nothing short to say has no entry.
  const [notice, watching, sessions, face] = await Promise.all([
    noticeSettingsOf(db, viewer),
    listWatching(db, viewer),
    recentSessions(db, viewer, togetherSettings().aiSessionIdleMs),
    accountFace({ email: user.email, name: user.name }),
  ]);
  // A row into Foxden Admin only for someone who can open it, the suite's Owner (`opensAdmin`).
  const inAdmin = settingsInAdmin();
  const serverUrl = serverSetupUrl();
  const owner = face.owner === true;
  // Admin's gateway would not serve AI now (no key): what only makes sense with AI says so in one line, or is left out.
  const ai = await aiReady("best");
  const groups = settingsMenu({ manage, inAdmin, serverUrl, opensAdmin: owner, hide: !ai && sessions.length === 0 ? ["ai-sessions"] : [] });
  const adminOnly = manage && !owner && (inAdmin.people !== null || serverUrl !== null);
  const watched = watching.pages.length + watching.spaces.length;
  const now: Partial<Record<SettingsPageId, ReactNode>> = {
    // Connected, the name and photo are Admin's (the account page says so and leads there).
    account: profileUrl() ? "Name and photo set in Admin" : user.email,
    notifications: `Digest: ${DIGEST_WORDS[notice.digest].toLowerCase()}${watched ? `, watching ${watched}` : ""}`,
    "ai-sessions": sessions.length ? count(sessions.length, "recent session", "recent sessions") : "None yet",
  };
  // A member is told to ask a manager: so they are named (People is a manager's page).
  const managers = manage ? [] : (await listPeople(db, viewer)).filter((p) => !p.agent && p.role === "admin" && p.status === "active").map((p) => p.name);
  if (manage) {
    const [people, brand, types, templates, ask, brain, profile, roomTypes] = await Promise.all([
      settingsInAdmin().people ? null : listPeople(db, viewer),
      brandOf(db, user.organisationId),
      listSpaceTypes(db, user.organisationId),
      organisationTemplates(db, viewer),
      askOn(db, user.organisationId),
      orgSwitches(db, user.organisationId),
      workspaceProfile(),
      offeredRoomTypes(db, user.organisationId),
    ]);
    const on = BRAIN_CAPABILITIES.filter((c) => brain[c].on).length;
    // While AI is off, what needs it waits: the row says so in one line rather than "on" (Ask, and the parts that need a model).
    const waitingForAi = ai ? 0 : BRAIN_CAPABILITIES.filter((c) => brain[c].on && CAPABILITIES[c].ai === "required").length;
    Object.assign(now, {
      people: people ? count(people.filter((p) => !p.agent).length, "person", "people") : undefined,
      company: profile?.name ?? brand.organisationName,
      brand: brand.logo ? "Your own logo" : brand.accent ? "Your own colour" : undefined,
      "space-types": count(types.length, "type", "types"),
      templates: templates.length ? count(templates.length, "template", "templates") : "None yet",
      "room-types": count(roomTypes.length, "type", "types"),
      search: ask ? (ai ? "Ask is on" : AI_OFF_UNTIL_KEY) : "Ask is off",
      brain: on ? (waitingForAi ? AI_OFF_UNTIL_KEY : `${on} of ${BRAIN_CAPABILITIES.length} parts on`) : "Off",
      email: email() ? "Set up" : "Not set up",
    } satisfies Partial<Record<SettingsPageId, ReactNode>>);
  }

  return (
    <div className="lib-page lib-settings lib-settings-home">
      <PageBand>
        <PageHeader title="Settings" description={manage ? "What is yours, how Vulpes is set up for everyone, and the server it runs on." : "Your account, what reaches you, and what an AI has done as you."} />
      </PageBand>
      <div className="lib-settings-me">
        {/* Your stored hue (den canon v9, 7.9), the one every other screen draws you in. */}
        <Person name={face.name ?? user.name} image={face.image} detail={user.email} hue={hueFor(user.id)} size="lg" />
        <Chip tone="quiet">{owner ? OWNER_CHIP : ROLE_COPY[user.role].label}</Chip>
      </div>
      {groups.map((group) => (
        <section key={group.id} className="lib-section" aria-labelledby={`settings-${group.id}`}>
          <h2 id={`settings-${group.id}`}>{group.label}</h2>
          <p className="lib-lede">{group.blurb}</p>
          <div className="lib-card-list">
            <List label={group.label}>
              {group.rows.map((row) => {
                const lead = <span className="fx-layout-icon" aria-hidden><Icon name={SETTINGS_ICONS[row.id]} size={18} /></span>;
                const trail = <span className="fx-layout-icon" aria-hidden><Icon name={row.inAdmin ? "arrow-up-right" : "chevron-right"} /></span>;
                return row.inAdmin ? (
                  <ListItem key={row.id} href={row.href} lead={lead} title={row.label} sub={row.blurb} meta="In Foxden Admin" trail={trail} wrap />
                ) : (
                  <ListItem key={row.id} asChild lead={lead} title={row.label} sub={row.blurb} meta={now[row.id]} trail={trail} wrap>
                    <Link href={row.href} />
                  </ListItem>
                );
              })}
            </List>
          </div>
        </section>
      ))}
      {adminOnly && <p className="lib-note lib-settings-foot">People and the server are managed in Foxden Admin, by an Owner. Ask one if something there should change.</p>}
      {!manage && (
        <p className="lib-note lib-settings-foot">
          How Vulpes is set up for everyone is its managers&apos; to change{managers.length ? `: ${everyName(managers)}` : ""}. Ask one of them if something here should work differently.
        </p>
      )}
    </div>
  );
}
