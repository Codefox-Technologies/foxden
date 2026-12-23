import { SETTINGS_PAGE_NAMES, type SettingsInAdmin } from "@codefox/shared/access";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { settingsMenu, type SettingsMenuGroup } from "@/packages/brand/react/settings-menu";
import { CUSTOMERS } from "@/lib/destinations/words";

const SECTIONS: { id: string; group: "you" | "workspace" | "server"; label: string; blurb: string; icon: IconName }[] = [
  { id: "profile", group: "you", label: "Profile", blurb: "Your name and photo.", icon: "user" },
  { id: "operator", group: "workspace", label: "Operator details", blurb: "Who operates the forms, as a respondent's disclosure names them.", icon: "building" },
  { id: "fennec", group: "workspace", label: `${CUSTOMERS} pairing`, blurb: `Send submissions to ${CUSTOMERS} as leads.`, icon: "link" },
  { id: "updates", group: "server", label: SETTINGS_PAGE_NAMES.updates, blurb: "The version running, and moving to a newer one.", icon: "download" },
  { id: "captcha", group: "server", label: "Captcha", blurb: "The provider keys a form's captcha needs.", icon: "shield-check" },
  { id: "api-keys", group: "server", label: "API keys", blurb: "Bearer keys for the REST API.", icon: "key" },
  { id: "activity", group: "server", label: SETTINGS_PAGE_NAMES.activity, blurb: "Who did what, and when.", icon: "activity" },
];

export function settingsRows({ inAdmin, serverUrl, profileUrl, opensAdmin, captcha, pairing }: {
  inAdmin: SettingsInAdmin; serverUrl: string | null; profileUrl: string | null; opensAdmin: boolean;
  /** Whether this Pampas keeps its own captcha keys. */
  captcha: boolean;
  /** Whether Fennec is paired here, by hand, rather than by the server. */
  pairing: boolean;
}): SettingsMenuGroup[] {
  return settingsMenu({
    pages: SECTIONS.filter((row) => (row.id !== "profile" || profileUrl) && (row.id !== "captcha" || captcha) && (row.id !== "fennec" || pairing)).map((row) => ({
      id: row.id,
      group: row.group,
      href: `/settings#${row.id}`,
      label: row.label,
      blurb: row.blurb,
      icon: <Icon name={row.icon} />,
      alone: row.id === "updates",
      adminHolds: row.id === "profile" ? "profile" as const : undefined,
    })),
    manage: true,
    inAdmin,
    serverUrl,
    profileUrl,
    opensAdmin,
    serverIcon: <Icon name="server" />,
  });
}
