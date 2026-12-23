import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { ApiError } from "@/lib/api/errors";
import { boardByKey } from "@/lib/api/lookups";
import { apiRead } from "@/lib/api/operations";
import { issuesText } from "@/lib/api/schemas";
import { loadTypeDefs } from "@/lib/core/defs";
import type { Id } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { MAX_SEARCH_LIMIT, searchRecords } from "./search";
import { myWorkItems } from "../mywork/my-work";

/** Additive to the contract (mcp-contract.json), never a rename. */
const Key = z.string().min(1).max(100);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const SearchInput = z.object({
  q: z.string().trim().min(1).max(200).describe("The words to find, in titles and text fields."),
  board: Key.optional().describe("Search one board (its key) instead of everything."),
  limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional().describe(`At most ${MAX_SEARCH_LIMIT} hits (default 20).`),
}).strict();

export const MyAssignmentsInput = z.object({
  include_done: z.boolean().optional().describe("Also list records in a done or cancelled stage."),
  due_by: z.string().regex(DATE).optional().describe("Only records due on or before this date (YYYY-MM-DD)."),
  limit: z.number().int().min(1).max(200).optional().describe("At most this many (default 50), soonest due first."),
}).strict();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return r.data;
}

/** Only types the caller already reached through a readable record. */
async function typeKeys(tx: Tx, ids: Iterable<Id>): Promise<Map<Id, string>> {
  const out = new Map<Id, string>();
  for (const id of new Set(ids)) out.set(id, (await loadTypeDefs(tx, id)).key);
  return out;
}

export async function searchOp(actor: Actor, raw: unknown) {
  const p = parse(SearchInput, raw);
  return apiRead(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const boardId = p.board ? boardByKey(scope, p.board).id : undefined;
    const r = await searchRecords(tx, actor, { q: p.q, boardId, limit: p.limit ?? 20 });
    const keys = await typeKeys(tx, [...r.hits.map((h) => h.typeId), ...r.byType.map((t) => t.typeId)]);
    return {
      q: r.q,
      total: r.total,
      hits: r.hits.map((h) => ({
        id: h.recordId, displayId: h.displayId, title: h.title, objectType: keys.get(h.typeId) ?? null,
        board: h.boardId ? scope.boards.get(h.boardId)?.key ?? null : null,
        snippet: h.snippet ? { field: h.snippet.fieldKey, text: h.snippet.parts.map((x) => x.text).join("") } : null,
      })),
      byType: r.byType.map((t) => ({ objectType: keys.get(t.typeId) ?? null, count: t.count })),
    };
  });
}

export async function myAssignmentsOp(actor: Actor, raw: unknown) {
  const p = parse(MyAssignmentsInput, raw);
  return apiRead(async (tx) => {
    const r = await myWorkItems(tx, actor, { includeDone: p.include_done ?? false, dueBy: p.due_by });
    const limit = p.limit ?? 50;
    const keys = await typeKeys(tx, r.items.map((i) => i.typeId));
    return {
      today: r.today,
      truncated: r.truncated || r.items.length > limit,
      items: r.items.slice(0, limit).map((i) => ({
        id: i.recordId, displayId: i.displayId, title: i.title, objectType: keys.get(i.typeId) ?? null,
        board: i.boardId ? r.scope.boards.get(i.boardId)?.key ?? null : null,
        due: i.due, stage: i.stage ? { key: i.stage.key, label: i.stage.label, category: i.stage.category } : null,
        via: i.via,
      })),
    };
  });
}

export const WORK_READ_TOOLS: WorkToolset = [
  tool({
    name: "search", title: "Search", scope: "read",
    description: "Search every record this credential can read (or one board) by words in titles and text fields. " +
      "Each hit names its record (id and display id), type and board, with a snippet from one readable field.",
  }, SearchInput, searchOp),
  tool({
    name: "my_assignments", title: "My assignments", scope: "read",
    description: "Records naming you in a person field that counts for My Work (assignee, owner, reviewer, and so on: each type's " +
      "roles in describe_workspace) that you can read now, across every board, soonest due by the type's deadline first, with their " +
      "main status's stage. Done and cancelled records only on request.",
  }, MyAssignmentsInput, myAssignmentsOp),
];
