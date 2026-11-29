"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { DIRECTORY_COPY, MEMBERSHIP_COPY, ORGANIZATION_COPY, SHARING_COPY } from "@codefox/shared/access";
import { SettingsHeaderSkeleton } from "@/components/skeletons";
import { SETTINGS_HEADS } from "./heads";

/** Each screen's header buttons, as an admin sees them (a `sm` one is a link). */
const ACTIONS: Record<string, { width: number; sm?: boolean }[]> = {
  pipelines: [{ width: 115, sm: true }],
  rules: [{ width: 105 }],
  templates: [{ width: 136 }],
  targets: [{ width: 163 }, { width: 172 }],
  people: [{ width: 146 }],
  customize: [{ width: 82, sm: true }],
  catalogue: [{ width: 192, sm: true }],
};

/** A directory's roster has its own link where Invite was; an import has a way back. Neither is drawn. */
const actionsFor = ([first = "", second]: string[], directory: boolean) =>
  (first === "people" && directory) || (first === "catalogue" && second) ? [] : (ACTIONS[first] ?? []);

/**
 * The settings screen's header while it loads, in the screen's own words:
 * one skeleton covers every screen, so it finds them by the address. A line
 * that runs to two at 1440 (Pages) or to four on a phone (Currencies) did so
 * under a one-line bar, and every card under it landed 20 to 60px lower
 * (Corwin). The two switches are the server's: whether partners are on
 * (Options names them) and whether the roster comes from a directory (People).
 * The buttons are an admin's, who keeps these screens: on a phone they
 * take a row of their own under the line.
 */
export function SettingsHeadSkeleton({ partners, directory, titleWidth }: { partners: boolean; directory: boolean; titleWidth?: number }) {
  const path = usePathname();
  const tp = useTranslations("settings.pages");
  const tt = useTranslations("settings.tabs");
  const tc = useTranslations("settings.currencies");
  const ts = useTranslations("pageSwitches");
  const screen = path.replace(/^\/settings\/?/, "").split("/");
  const fromCatalogue = (key: string) => ({ title: tp(`${key}Title`), description: tp(`${key}Description`) });
  const customize = { leads: "customizeLeads", contacts: "customizeContacts", companies: "customizeCompanies", deals: "customizeDeals" } as Record<string, string>;
  const words = (() => {
    switch (screen[0]) {
      case "":
        return fromCatalogue("workspace");
      case "account":
        return fromCatalogue("account");
      case "rules":
        return fromCatalogue("automation");
      case "pipelines":
      case "templates":
      case "webhooks":
      case "integrations":
      case "audit":
        return fromCatalogue(screen[0]);
      case "synced-email":
        return fromCatalogue("syncedEmail");
      case "currencies":
        return { title: tc("title"), description: tc("description") };
      case "pages":
        return { title: ts("title"), description: ts("description") };
      case "customize": {
        const tab = customize[screen[1] ?? ""];
        return tab ? { title: tt(tab), description: tp(`${tab}Description`) } : undefined;
      }
      case "people":
        return {
          title: MEMBERSHIP_COPY.peopleTitle,
          description: directory ? DIRECTORY_COPY.blurb : MEMBERSHIP_COPY.peopleBlurb,
        };
      case "organization":
        return { title: ORGANIZATION_COPY.title, description: ORGANIZATION_COPY.blurb };
      case "sharing":
        return { title: SHARING_COPY.title, description: SHARING_COPY.blurb };
      case "mcp":
      case "targets":
      case "jobs":
      case "picklists":
        return SETTINGS_HEADS[screen[0]];
      case "company-matching":
        return SETTINGS_HEADS.companyMatching;
      case "catalogue":
        return screen[1] === "import" ? SETTINGS_HEADS.catalogueImport : SETTINGS_HEADS.catalogue;
      case "options":
        return { title: SETTINGS_HEADS.options.title, description: SETTINGS_HEADS.options.description(partners) };
      default:
        return undefined;
    }
  })();
  return <SettingsHeaderSkeleton titleWidth={titleWidth} words={words} actions={actionsFor(screen, directory)} />;
}
