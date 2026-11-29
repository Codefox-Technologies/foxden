import "server-only";
import { effectiveVisibility, type Visibility } from "@codefox/shared/access";
import { getDb } from "./db";

/**
 * Org-level defaults an admin sets once, on the Organization settings page.
 *
 * Separate from `lib/org-brand.ts` (which is the notetaker's name and picture)
 * and from the `organizations` table (which is identity: id, domain, name)
 * because these are *policy* — what happens to things nobody has made a choice
 * about yet. Corsac keeps the equivalent in its instance settings, and both
 * read the same shared `Visibility` type, so "default sharing" means one thing
 * across the suite.
 *
 * Works with no database, like everything else in this tree: the single-tenant
 * install has no `organizations` row either, and returning the built-in default
 * is the right answer rather than an error.
 */

export interface OrgSettings {
  /** The level a newly created meeting starts at when nothing else decides. */
  defaultSharing: Visibility;
}

/**
 * The default when an org has never chosen: `private`.
 *
 * The strictest rung, on purpose. A notetaker records things
 * people did not plan to publish, and "everyone at the org can read it" is a
 * decision somebody should make, not one they inherit. An org that wants the
 * shared notetaker back sets `org` once on the Organization settings page, and
 * an org that already chose keeps its row — this only moves orgs with no
 * `org_settings` row. Meetings that already exist keep their own visibility.
 */
export const DEFAULT_ORG_SETTINGS: OrgSettings = { defaultSharing: "private" };

/** The level an admin explicitly chose, or null when this org never chose. */
export async function chosenSharing(orgId: string): Promise<Visibility | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ default_sharing: string }[]>`
    select default_sharing from org_settings where org_id = ${orgId} limit 1`;
  if (!row) return null;
  // Folded, not trusted: the column is free text and a value written
  // by an older build (or by hand) must resolve to something the ladder knows.
  return effectiveVisibility(row.default_sharing, DEFAULT_ORG_SETTINGS.defaultSharing);
}

export async function getOrgSettings(orgId: string): Promise<OrgSettings> {
  return { defaultSharing: (await chosenSharing(orgId)) ?? DEFAULT_ORG_SETTINGS.defaultSharing };
}

/**
 * The level a user's calendar auto-share rule shares AT.
 *
 * Not `getOrgSettings().defaultSharing`, on purpose. Auto-share is something a
 * person opts into ("share my internal meetings"), and the private floor above
 * would turn that opt-in into a silent no-op — every "shared" meeting landing
 * private. So an org that never chose still shares auto-shared meetings with
 * everyone at the org, as it always did; an org whose admin picked a level
 * gets that level, private included.
 */
export async function autoShareLevel(orgId: string): Promise<Visibility> {
  return (await chosenSharing(orgId)) ?? "org";
}

export async function setOrgDefaultSharing(
  orgId: string,
  level: Visibility,
  updatedBy: string,
): Promise<OrgSettings> {
  const db = getDb();
  if (!db) return DEFAULT_ORG_SETTINGS;
  await db`
    insert into org_settings (org_id, default_sharing, updated_at, updated_by)
    values (${orgId}, ${level}, ${new Date().toISOString()}, ${updatedBy})
    on conflict (org_id) do update
      set default_sharing = excluded.default_sharing,
          updated_at      = excluded.updated_at,
          updated_by      = excluded.updated_by`;
  return { defaultSharing: level };
}
