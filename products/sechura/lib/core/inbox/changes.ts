import type { Actor } from "@/lib/access/actor";
import { changesWaitingOn, type WaitingChange } from "@/lib/changesets/proposals";
import type { Tx } from "@/lib/db/tx";
import { wantsNotice } from "../preferences/keys";
import { notificationPrefsOf, readPreferences, setPreference } from "../preferences/store";

/**
 * A change set has no `notification` row, so these are read from the change sets themselves: one goes by
 * itself once it is approved, turned down or no longer theirs to decide. What the person read or cleared
 * is a preference.
 */
export interface ChangeNotice extends WaitingChange { read: boolean }
type Seen = { read: string[]; cleared: string[] };

const seenOf = async (tx: Tx, actor: Actor): Promise<Seen> =>
  ((await readPreferences(tx, actor, ["changes_seen"])).changes_seen as Seen | undefined) ?? { read: [], cleared: [] };

export async function changeNotices(tx: Tx, actor: Actor): Promise<ChangeNotice[]> {
  if (!wantsNotice(await notificationPrefsOf(tx, actor.principal.id), "approval", "inbox")) return [];
  const waiting = await changesWaitingOn(tx, actor);
  if (!waiting.length) return [];
  const seen = await seenOf(tx, actor);
  return waiting.filter((c) => !seen.cleared.includes(c.id)).map((c) => ({ ...c, read: seen.read.includes(c.id) }));
}

/** All, when none are named. Returns how many changed. Run inside `withCommandTx`. */
export async function setChangesSeen(tx: Tx, actor: Actor, action: "read" | "archive", ids?: readonly string[]): Promise<number> {
  const all = await changeNotices(tx, actor);
  const hit = all.filter((c) => (!ids || ids.includes(c.id)) && (action === "archive" || !c.read)).map((c) => c.id);
  if (!hit.length) return 0;
  const seen = await seenOf(tx, actor);
  const open = new Set((await changesWaitingOn(tx, actor)).map((c) => c.id));
  const keep = (list: string[]) => [...new Set(list)].filter((id) => open.has(id));
  await setPreference(tx, actor, "changes_seen", { read: keep([...seen.read, ...hit]), cleared: keep(action === "archive" ? [...seen.cleared, ...hit] : seen.cleared) });
  return hit.length;
}
