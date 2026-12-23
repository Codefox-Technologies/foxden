import "server-only";
import { effectiveVisibility, type Visibility } from "@codefox/shared/access";
import { getDb } from "./db";

/**
 * What happens to things nobody has made a choice about yet. Without a database the built-in default is the
 * right answer.
 */

export interface OrgSettings {
  /** For a new meeting, when nothing else decides. */
  defaultSharing: Visibility;
}

/**
 * The strictest rung on purpose: a notetaker records things people did not plan to publish, so sharing with
 * the org must be somebody's decision. Existing meetings keep their own visibility.
 */
const DEFAULT_ORG_SETTINGS: OrgSettings = { defaultSharing: "private" };

/** null when this org never chose. */
export async function chosenSharing(orgId: string): Promise<Visibility | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ default_sharing: string }[]>`
    select default_sharing from org_settings where org_id = ${orgId} limit 1`;
  if (!row) return null;
  // The column is free text, so an unknown value must fold to something the ladder knows.
  return effectiveVisibility(row.default_sharing, DEFAULT_ORG_SETTINGS.defaultSharing);
}

export async function getOrgSettings(orgId: string): Promise<OrgSettings> {
  return { defaultSharing: (await chosenSharing(orgId)) ?? DEFAULT_ORG_SETTINGS.defaultSharing };
}

/**
 * Not `getOrgSettings().defaultSharing`, on purpose: a person opted in to auto-share, and the private default
 * would make that do nothing. An org that never chose shares with everyone; a level an admin picked is used,
 * private included.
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
