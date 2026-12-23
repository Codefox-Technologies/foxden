"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { DIRECTORY_COPY, MEMBERSHIP_COPY } from "@codefox/shared/access";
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

/** A directory's roster has its own link where Invite was, which is not drawn. */
const actionsFor = ([first = ""]: string[], directory: boolean) =>
  first === "people" && directory ? [] : (ACTIONS[first] ?? []);

/**
 * The settings screen's header while it loads, in the screen's own words:
 * one skeleton covers every screen, so it finds them by the address. A line
 * that runs to two at 1440 or to four on a phone did so
 * under a one-line bar, and every card under it landed 20 to 60px lower
 * (Corwin). The switch is the server's: whether the roster comes from a directory (People).
 * The buttons are an admin's, who keeps these screens: on a phone they
 * take a row of their own under the line.
 */
export function SettingsHeadSkeleton({ directory, titleWidth }: { directory: boolean; titleWidth?: number }) {
  const path = usePathname();
  const tp = useTranslations("settings.pages");
  const tt = useTranslations("settings.tabs");
  const screen = path.replace(/^\/settings\/?/, "").split("/");
  const fromCatalogue = (key: string) => ({ title: tp(`${key}Title`), description: tp(`${key}Description`) });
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
      case "integrations":
      case "audit":
        return fromCatalogue(screen[0]);
      case "customize":
        return { title: tt("dataModel"), description: tp("dataModelDescription") };
      case "people":
        return {
          title: MEMBERSHIP_COPY.peopleTitle,
          description: directory ? DIRECTORY_COPY.blurb : MEMBERSHIP_COPY.peopleBlurb,
        };
      case "targets":
      case "jobs":
        return SETTINGS_HEADS[screen[0]];
      case "catalogue":
        return SETTINGS_HEADS.catalogue;
      default:
        return undefined;
    }
  })();
  return <SettingsHeaderSkeleton titleWidth={titleWidth} words={words} actions={actionsFor(screen, directory)} />;
}
