import "server-only";
import type { SettingsInAdmin } from "@codefox/shared/access";
import { adminFeed } from "./admin-feed";
import { adminSetupUrl } from "./ai-error-messages";
import { adminPeopleUrl, peopleManagedBy } from "./people-from-admin";

/**
 * What this Arctic hands to Codefox Admin, and where each lives there (`SettingsInAdmin`, root AGENTS.md "Settings:
 * whose, and where"): People while Admin manages people. Arctic keeps its Company page, as Library does: the default
 * sharing for new meetings on it is Arctic's own, and the company's name there reads "Set in Admin" while Admin holds
 * it (lib/workspace-profile.ts). An Arctic running alone answers null for both and keeps every page.
 */
export function settingsInAdmin(): SettingsInAdmin {
  return { people: peopleManagedBy() === "admin" ? adminPeopleUrl() : null, company: null };
}

/**
 * Admin's page for the whole server's setup while Admin is connected (the feed pair, `lib/admin-feed.ts`), else
 * null. The Server part of the menu leads there beside Arctic's own server pages. Arctic keeps its own Updates page
 * either way, until Admin can update it.
 */
export function serverSetupUrl(): string | null {
  return adminFeed() ? adminSetupUrl(process.env) : null;
}
