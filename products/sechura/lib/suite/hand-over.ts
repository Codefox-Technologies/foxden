import { sql } from "drizzle-orm";
import type { HandOverAnswer, Holdings } from "@codefox/shared/contracts/hand-over.ts";
import { actorFromPrincipal, principalRowFrom, teamIdsOf } from "@/lib/access/actor";
import { removals } from "@/lib/access/feed";
import { myWorkItems } from "@/lib/core/mywork/my-work";
import { one, withReadSnapshot } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";

/**
 * A count only. It is not moved from there: changing who a record is for runs the board's automations,
 * which may write to a client, so a manager passes it on from the board.
 */
export async function holdingsOf(id: string): Promise<Holdings | null> {
  if (!isUuid(id)) return null;
  const found = await withReadSnapshot(async (tx) => {
    const row = await one<Record<string, unknown>>(tx, sql`SELECT * FROM principal WHERE id = ${id} AND kind IN ('member', 'guest')`);
    if (!row) return null;
    const person = principalRowFrom(row);
    // Somebody suspended a minute ago reads nothing here, and holds as much as before.
    const actor = actorFromPrincipal({ ...person, deactivatedAt: null }, await teamIdsOf(tx, id));
    // ponytail: reads every row to count them; a count query per type if one person ever holds more than this.
    const { items, scope } = await myWorkItems(tx, actor, { perType: 10_000 });
    const isPrivate = (boardId: string | null) => !boardId || scope.boards.get(boardId)?.visibility === "private";
    return { off: person.deactivatedAt !== null, count: items.length, private: items.filter((i) => isPrivate(i.boardId)).length };
  });
  if (!found) return null;
  // Still on though Admin removed them: the last manager, whom the sync keeps (lib/people/from-admin.ts).
  const kept = !found.off && ((await removals().catch(() => null))?.has(id) ?? false);
  return { person: found.off ? "off" : kept ? "kept" : "on", holdings: [{ kind: "tasks", count: found.count, private: found.private, left: "not_moved_here" }] };
}

export async function handOver({ person }: { person: string }): Promise<HandOverAnswer["moved"]> {
  const tasks = (await holdingsOf(person))!.holdings[0]!;
  return [{ kind: "tasks", moved: 0, private: tasks.private, left: tasks.count - tasks.private, reason: "not_moved_here" }];
}
