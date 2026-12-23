import { SUITE_PAGES } from "@codefox/shared/apps/pages.ts";
import { Building2, CheckSquare, DoorOpen, FileText, Globe, History, LayoutGrid, Repeat, Settings, Settings2, ShieldCheck, Timer, User, Users, UsersRound, Webhook } from "lucide-react";
import { createElement } from "react";
import { MEMBERSHIP_COPY } from "@codefox/shared/access/copy.ts";
import { SETTINGS_PAGE_NAMES } from "@codefox/shared/access/ia.ts";
import { settingsMenu, type SettingsMenuPage } from "@/packages/brand/react/settings-menu";
import type { settingsAccess } from "@/lib/in-admin";
import { ICON } from "@/components/ui/icons";

export type SettingsAccess = Awaited<ReturnType<typeof settingsAccess>>;

export function configGroupsFor(access: SettingsAccess, path = "") {
  const pages: SettingsMenuPage[] = [
    { id: "profile", group: "you", href: "/settings/security", label: "Profile", blurb: "Your name and photo.", icon: createElement(User, ICON), adminHolds: "profile" },
    { id: "security", group: "you", href: "/settings/security", label: "Security", blurb: "Your sessions, this browser's notices, API keys and password.", icon: createElement(ShieldCheck, ICON) },
    { id: "workspace", group: "workspace", href: "/settings/workspace", label: "Workspace", blurb: "Clock, working hours, holidays, currency and AI.", icon: createElement(Settings2, ICON) },
    { id: "people", group: "workspace", href: "/settings/people", adminHolds: "people", label: SETTINGS_PAGE_NAMES.people, blurb: MEMBERSHIP_COPY.peopleBlurb, icon: createElement(Users, ICON), manage: true },
    { id: "teams", group: "workspace", href: "/settings/teams", label: "Teams", blurb: "Who work is routed to, and what groups of people may do.", icon: createElement(UsersRound, ICON) },
    { id: "clients", group: "workspace", href: "/settings/clients", manage: true, label: "Client accounts", blurb: "Your customers and the contacts who use the portal.", icon: createElement(Building2, ICON) },
    { id: "portal", group: "workspace", href: "/settings/portal", manage: true, label: "Client portal", blurb: "The switch, sign-in, branding and custom domains.", icon: createElement(DoorOpen, ICON) },
    { id: "approval-policies", group: "workspace", href: "/settings/approval-policies", label: "Approval policies", blurb: "Who approves what, in which order.", icon: createElement(CheckSquare, ICON) },
    { id: "sla", group: "workspace", href: "/settings/sla", label: "SLA policies", blurb: "Response and resolution targets.", icon: createElement(Timer, ICON) },
    { id: "documents", group: "workspace", href: "/settings/documents", label: "Documents and emails", blurb: "What a record prints, and the words Sechura sends.", icon: createElement(FileText, ICON) },
    { id: "sharing", group: "workspace", href: "/settings/sharing", manage: true, label: SETTINGS_PAGE_NAMES.sharing, blurb: "Every public link, and the button that stops it.", icon: createElement(Globe, ICON) },
    { id: "changes", group: "workspace", href: "/settings/changes", label: "Changes", blurb: "Changes to the setup that wait for a yes, and the way back.", icon: createElement(LayoutGrid, ICON) },
    { id: "webhooks", group: "server", href: "/settings/webhooks", manage: true, label: "Mail and webhooks", blurb: "Mail that becomes a record, and what other systems call.", icon: createElement(Webhook, ICON) },
    { id: "audit", group: "server", href: "/settings/audit", manage: true, label: SETTINGS_PAGE_NAMES.activity, blurb: "Who did what, and when.", icon: createElement(History, ICON) },
    { id: "sign-in", group: "server", href: "/settings/sign-in", label: "Sign-in", blurb: "How people sign in to this installation.", icon: createElement(Settings, ICON), manage: true },
    { id: "updates", group: "server", href: "/settings/updates", label: SETTINGS_PAGE_NAMES.updates, blurb: "Check for a newer version.", icon: createElement(Repeat, ICON), manage: true, alone: true },
  ];
  const visible = pages.filter((p) => (p.id !== "profile" || access.profileUrl) && (p.id !== "sign-in" || !access.signInInAdmin));
  const current = visible.find(({ href }) => path === href || path.startsWith(href + "/"))?.id;
  return settingsMenu({ ...access, pages: visible, current, serverIcon: createElement(Settings, ICON) });
}

/** The palette must not put a hidden setting or a route handed to Admin back into this person's menu. */
export function hiddenPaletteSettings(access: SettingsAccess): string[] {
  const visible = new Set(configGroupsFor(access).flatMap((group) => group.items.map((row) => row.href)));
  return (SUITE_PAGES.sechura ?? []).map((page) => page.path)
    .filter((path) => /^\/settings\//.test(path) && !visible.has(path));
}
