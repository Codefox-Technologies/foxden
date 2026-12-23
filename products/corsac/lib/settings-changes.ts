import { isVisibility } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { resetEmbedAllowlistCache } from "@/lib/embed/allowlist";
import { offOnPlayground, playgroundOn } from "@/lib/playground";
import { InvalidSettingsError, updateInstanceSettings } from "@/lib/settings";

/**
 * Shared by the server actions and the `update_settings` tool, so both refuse the same way. The message of
 * `InvalidSettingsError` is safe to show. The caller has already checked that the person may manage Corsac.
 */

/**
 * Existing documents are untouched. Every document on the playground is private, so a wider default is refused
 * there.
 */
export async function setDefaultSharing(dbx: DbOrTx, raw: string): Promise<void> {
  if (!isVisibility(raw)) throw new InvalidSettingsError("Unknown sharing level");
  if (raw !== "private" && playgroundOn())
    throw new InvalidSettingsError(`${offOnPlayground("Sharing")} Every document here stays private to its owner.`);
  await updateInstanceSettings(dbx, { defaultSharing: raw });
}

/**
 * A wildcard or anything but a bare origin refuses the whole save (`updateInstanceSettings`). Off on the
 * playground.
 */
export async function setEmbedOrigins(dbx: DbOrTx, entries: string[]): Promise<void> {
  if (playgroundOn()) throw new InvalidSettingsError(offOnPlayground("Embedded signing"));
  await updateInstanceSettings(dbx, { embedAllowedOrigins: entries });
  resetEmbedAllowlistCache();
}
