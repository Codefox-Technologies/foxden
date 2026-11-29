import { isVisibility } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { resetEmbedAllowlistCache } from "@/lib/embed/allowlist";
import { offOnPlayground, playgroundOn } from "@/lib/playground";
import { InvalidSettingsError, updateInstanceSettings } from "@/lib/settings";

/**
 * Two Settings changes with a rule beyond `updateInstanceSettings`' validation, shared by their server actions and
 * the `update_settings` tool so both refuse the same way. Each throws `InvalidSettingsError` with a message for the
 * person who asked; the caller has already checked that they may manage Corsac.
 */

/**
 * Where new documents start on the sharing ladder (Settings, Sharing). Existing documents are untouched,
 * deliberately: a default is about what happens next. Every document on the playground is private, whatever this
 * says, so a wider default is refused there rather than read as if it applied.
 */
export async function setDefaultSharing(dbx: DbOrTx, raw: string): Promise<void> {
  if (!isVisibility(raw)) throw new InvalidSettingsError("Unknown sharing level");
  if (raw !== "private" && playgroundOn())
    throw new InvalidSettingsError(`${offOnPlayground("Sharing")} Every document here stays private to its owner.`);
  await updateInstanceSettings(dbx, { defaultSharing: raw });
}

/**
 * Which origins may frame the signing page (embedded signing, Settings, Organization). Entries are validated by
 * `updateInstanceSettings`: a wildcard or anything but a bare origin refuses the whole save, so a typo cannot widen
 * who may frame it. Off on the playground.
 */
export async function setEmbedOrigins(dbx: DbOrTx, entries: string[]): Promise<void> {
  if (playgroundOn()) throw new InvalidSettingsError(offOnPlayground("Embedded signing"));
  await updateInstanceSettings(dbx, { embedAllowedOrigins: entries });
  resetEmbedAllowlistCache();
}
