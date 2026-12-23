import { and, asc, desc, inArray, sql, type SQL } from "drizzle-orm";
import { HEAD } from "@/lib/brand/head";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents, users } from "@/lib/db/schema";

export const ACTIVITY_PAGE = 100;

/** Foxden Admin for what Growth did on its word, Growth itself for what its own workers do. */
const FROM_ADMIN = new Set(["user.role_changed", "user.agent_added"]);
export const systemActor = (action: string): string => (FROM_ADMIN.has(action) ? "Foxden Admin" : HEAD.name);

export interface ActivityEntry {
  id: string;
  at: Date;
  actor: { name: string; agent: boolean } | { system: true };
  action: string;
  target: string | null;
  meta: Record<string, string | number | boolean | null>;
}

/** To the microsecond. */
const cursorOf = (r: { k: string; id: string }): string => Buffer.from(`${r.k}|${r.id}`).toString("base64url");
function readCursor(raw: string | null | undefined): { k: string; id: string } | null {
  if (!raw) return null;
  const [k, id] = Buffer.from(raw, "base64url").toString("utf8").split("|");
  return k && id && !Number.isNaN(Date.parse(k)) ? { k, id } : null;
}

/**
 * A page of the log, newest first. An entry keeps ids only, so names are read now; an account Growth no longer has
 * reads as "a former member".
 */
export async function activityPage(
  db: DbOrTx,
  opts: { after?: string | null; before?: string | null; limit?: number; actions?: readonly string[]; where?: SQL } = {},
): Promise<{ entries: ActivityEntry[]; more: boolean; next: string | null; prev: string | null }> {
  const limit = opts.limit ?? ACTIVITY_PAGE;
  const back = readCursor(opts.before);
  const after = back ? null : readCursor(opts.after);
  const key = sql<string>`to_char(${auditEvents.at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const only = opts.actions ? (opts.actions.length ? inArray(auditEvents.action, [...opts.actions]) : sql`false`) : undefined;
  const rows = await db
    .select({ e: auditEvents, k: key })
    .from(auditEvents)
    .where(
      and(
        only,
        opts.where,
        after
          ? sql`(${auditEvents.at}, ${auditEvents.id}) < (${after.k}::timestamptz, ${after.id})`
          : back
            ? sql`(${auditEvents.at}, ${auditEvents.id}) > (${back.k}::timestamptz, ${back.id})`
            : undefined,
      ),
    )
    .orderBy(...(back ? [asc(auditEvents.at), asc(auditEvents.id)] : [desc(auditEvents.at), desc(auditEvents.id)]))
    .limit(limit + 1);
  const more = rows.length > limit;
  const read = rows.slice(0, limit);
  const page = back ? read.reverse() : read;
  const ids = [...new Set(page.flatMap(({ e }) => [e.actorId, e.targetType === "user" ? e.targetId : null]).filter((x): x is string => Boolean(x)))];
  const people = ids.length ? await db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, ids)) : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  const first = page[0];
  const last = page.at(-1);
  return {
    more: back ? true : more,
    next: (back || more) && last ? cursorOf({ k: last.k, id: last.e.id }) : null,
    prev: (back ? more : after !== null) && first ? cursorOf({ k: first.k, id: first.e.id }) : null,
    entries: page.map(({ e: r }) => {
      const actor = r.actorType === "system" ? null : byId.get(r.actorId ?? "");
      const target = r.targetType === "user" && r.targetId ? (byId.get(r.targetId)?.name ?? "a former member") : null;
      return {
        id: r.id,
        at: r.at,
        actor: r.actorType === "system" ? { system: true as const } : { name: actor?.name ?? "A former member", agent: actor?.kind === "agent" },
        action: r.action,
        target,
        meta: r.meta,
      };
    }),
  };
}
