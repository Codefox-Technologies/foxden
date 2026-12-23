import { createHash } from "node:crypto";
import { socialRequest } from "@/lib/social/http";
import { readFailure } from "./reading";

interface Page {
  success?: boolean;
  status?: string;
  pagination?: { nextCursor?: string | number; cursor?: string; next_cursor?: string | number; hasMore?: boolean; has_next?: boolean; has_more?: boolean };
  nextCursor?: string;
  next_cursor?: string;
  has_more?: boolean;
  hasMore?: boolean;
  meta?: { accountsFailed?: number; accountsSkipped?: unknown[]; truncatedAccounts?: unknown[] };
  partial?: boolean;
  from_snapshot?: boolean;
  skipped?: unknown[];
}

type Position = { token?: string; after?: string };
type Progress = { start: number; positions: Record<string, Position> };
const digest = (id: string) => createHash("sha256").update(id).digest("hex");

export class InboxLimit extends Error {}

/** Only unfinished parent and child lists are kept. Never persist URLs, contact ids or response rows. */
export function pages(origin: string, allow: readonly string[], authorization: string, saved: unknown) {
  let remaining = 40;
  const previous = saved as Progress | undefined;
  const progress: Progress = { start: previous?.start ?? Date.now(), positions: {} };
  function position(key: string) {
    const current = { ...previous?.positions?.[key] };
    progress.positions[key] = current;
    return current;
  }
  function* items<T extends { id: string }>(rows: T[], pos: Position) {
    const index = pos.after ? rows.findIndex(row => row.id && digest(String(row.id)) === pos.after) : -1;
    for (const row of rows.slice(index + 1)) {
      yield row;
      // Only move past a parent when every nested request for it has finished.
      if (row.id) pos.after = digest(String(row.id));
    }
  }
  function* targets<T extends { id: string }>(rows: T[]) {
    yield* items(rows, position("targets"));
    delete progress.positions.targets;
  }
  async function* read<T extends { id: string }>(path: string, params: Record<string, string>, field: string, cursorKey = "cursor") {
    const query = new URLSearchParams(params);
    const key = digest(origin + path + "?" + query);
    const pos = position(key);
    const seen = new Set<string>();
    if (pos.token) {
      query.set(cursorKey, pos.token);
      seen.add(pos.token);
    }
    for (;;) {
      if (--remaining < 0) throw new InboxLimit();
      const res = await socialRequest({ method: "GET", url: `${origin}${path}?${query}`, headers: { authorization }, allow });
      if (res.status !== 200) throw readFailure(res, "Inbox");
      const body = res.json<Page & Record<string, unknown>>();
      const rows = body[field] ?? body.data;
      if (body.success === false || body.status === "error" || !Array.isArray(rows)) throw new Error("Missing inbox page");
      yield* items(rows as T[], pos);
      if (body.from_snapshot || body.partial || body.meta?.accountsFailed || body.meta?.accountsSkipped?.length || body.meta?.truncatedAccounts?.length || body.skipped?.length) throw new Error("Incomplete inbox");
      const p = body.pagination;
      const more = p?.hasMore ?? p?.has_next ?? p?.has_more ?? body.hasMore ?? body.has_more;
      const next = p?.nextCursor ?? p?.cursor ?? p?.next_cursor ?? body.nextCursor ?? body.next_cursor;
      if (more === false || (!more && next == null)) break;
      if ((typeof next !== "string" && typeof next !== "number") || next === "" || String(next).length > 4096 || seen.has(String(next))) throw new Error("Invalid inbox cursor");
      seen.add(String(next));
      delete pos.after;
      pos.token = String(next);
      query.set(cursorKey, pos.token);
    }
    delete progress.positions[key];
  }
  return Object.assign(read, { progress, targets });
}

export type Pages = ReturnType<typeof pages>;

export function segment(id: string) {
  if (!id || id === "." || id === "..") throw new Error("Invalid inbox id");
  return encodeURIComponent(id);
}
