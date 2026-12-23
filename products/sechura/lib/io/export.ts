import { headingWithUnit } from "@/lib/core/fields/units";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey, type AccessScope } from "@/lib/access/boards";
import { requireCapability } from "@/lib/access/capabilities";
import { loadTypeDefs } from "@/lib/core/defs";
import { clientAccountKeys } from "@/lib/clients/accounts";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import { fieldType } from "@/lib/core/fields/registry";
import type { Attr, Condition, Operand, SortSpec } from "@/lib/core/query/ast";
import { listUpTo } from "@/lib/core/query/list";
import { getRecord } from "@/lib/core/records/read";
import { LINK_LIST_MAX, readableLinkCells, type LinkCell } from "@/lib/core/records/links";
import type { BoardRow, FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { withReadSnapshot, type Tx } from "@/lib/db/tx";
import { cellField, cellFields, formatCell, type CellNames } from "./cells";
import { writeCsv } from "./csv";
import { cellNames } from "./resolver";
import type { Cell, SheetFormat } from "./sheet";
import { writeXlsx } from "./xlsx";
import { attrLabels } from "@/lib/core/roles";

/**
 * Rows come ONLY from `listRecords` with the exporter's own actor, and link cells omit targets they can't
 * read. The view's grouping becomes the leading sort key and the first column, so each group's rows sit
 * together.
 */
export interface ViewDefinition {
  filter: Condition | null;
  sort: SortSpec[];
  groupBy: Operand | null;
  /** Field keys and attrs ("title", "number", …) in order; empty → every column. */
  columns: string[];
  kanban?: { statusField: string };
}

/** An XLSX sheet's row limit, less the header. CSV has none. */
export const XLSX_MAX_ROWS = 1_048_575;
const PAGE = 5_000; // Each page of a sorted view finds and sorts the whole view again, so few of them

const ATTR_LABELS: Partial<Record<Attr, string>> = {
  number: "ID", title: "Title", board: "Board", parent: "Parent", created_at: "Created", updated_at: "Updated",
  created_by: "Created by", updated_by: "Updated by", archived: "Archived", client_account: "Client account",
};

type Column = { attr: Attr; label: string } | { field: FieldDef; label: string };

/** `hidden`: fields a field rule hides from the exporter, never a column. */
export function columnsFor(defs: ObjectTypeDef, view: ViewDefinition, group: Operand | null, hidden: ReadonlyMap<Id, Id> = new Map()): Column[] {
  const keys = view.columns.length ? view.columns : ["number", "title", ...cellFields(defs).map((f) => f.key)];
  const out: Column[] = [];
  const seen = new Set<string>();
  const add = (key: string) => {
    if (seen.has(key)) return;
    const f = defs.fields.find((x) => x.key === key);
    if (f) {
      if (cellField(f) && !hidden.has(f.id)) out.push({ field: f, label: headingWithUnit(f.name, f.options.unit) });
    } else if (key in ATTR_LABELS) {
      // As the type names them.
      out.push({ attr: key as Attr, label: key === "title" || key === "number" ? attrLabels(defs)[key] : ATTR_LABELS[key as Attr]! });
    } else {
      throw new DomainError("validation", `"${key}" isn't a column of ${defs.name}.`);
    }
    seen.add(key);
  };
  if (group) add("field" in group ? group.field : group.attr);
  for (const k of keys) add(k);
  return out;
}

async function parentId(tx: Tx, actor: Actor, scope: AccessScope, id: Id | null, cache: Map<Id, string | null>): Promise<Cell> {
  if (!id) return null;
  if (!cache.has(id)) {
    try {
      cache.set(id, (await getRecord(tx, actor, id, scope)).record.displayId);
    } catch (e) {
      if (!isDomainError(e) || e.code !== "not_found") throw e;
      cache.set(id, null); // A parent they can't read is left blank, never named
    }
  }
  return cache.get(id)!;
}

/** An account's key, looked up once per export transaction. */
const accountKeyCache = new WeakMap<Tx, Map<Id, string | null>>();
async function accountKey(tx: Tx, id: Id): Promise<string | null> {
  let m = accountKeyCache.get(tx);
  if (!m) accountKeyCache.set(tx, (m = new Map()));
  if (!m.has(id)) m.set(id, (await clientAccountKeys(tx, [id])).get(id)?.key ?? null);
  return m.get(id)!;
}

async function rowCells(
  tx: Tx, actor: Actor, scope: AccessScope, defs: ObjectTypeDef, cols: Column[], rec: RecordRow, names: CellNames, parents: Map<Id, string | null>,
  links: Record<string, LinkCell> | undefined,
): Promise<Cell[]> {
  const out: Cell[] = [];
  for (const c of cols) {
    if ("field" in c) {
      out.push(formatCell(defs, c.field, rec.values[c.field.key], names, links?.[c.field.key]?.items.map((l) => l.displayId)));
      continue;
    }
    switch (c.attr) {
      case "number": out.push(rec.displayId); break;
      case "title": out.push(rec.title); break;
      case "board": out.push(scope.boards.get(rec.boardId)?.name ?? null); break;
      case "parent": out.push(await parentId(tx, actor, scope, rec.parentId, parents)); break;
      case "created_at": out.push(rec.createdAt.toISOString()); break;
      case "updated_at": out.push(rec.updatedAt.toISOString()); break;
      case "created_by": out.push(names.principal(rec.createdBy) ?? null); break;
      case "updated_by": out.push(names.principal(rec.updatedBy) ?? null); break;
      case "archived": out.push(rec.archivedAt !== null); break;
      // What a re-import names, never its id.
      case "client_account": out.push(rec.clientAccountId ? await accountKey(tx, rec.clientAccountId) : null); break;
    }
  }
  return out;
}

export interface ExportTable { board: BoardRow; headers: string[]; rows: Cell[][] }

export async function buildViewTable(actor: Actor, input: { board: string; view: ViewDefinition; maxRows?: number }): Promise<ExportTable> {
  requireCapability(actor, "export");
  return withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const board = readableBoardByKey(scope, input.board) ?? (scope.grants.has(input.board) ? scope.boards.get(input.board) : undefined);
    if (!board) throw notFound("board");
    const defs = await loadTypeDefs(tx, board.objectTypeId);
    const view = input.view;
    const group: Operand | null = view.groupBy ?? (view.kanban ? { field: view.kanban.statusField } : null);
    const sort: SortSpec[] = [...(group ? [{ operand: group, dir: "asc" as const }] : []), ...(view.sort ?? [])];
    const cols = columnsFor(defs, view, group, scope.rules.hidden);
    // `cols` already leaves out a field a rule hides from the reader.
    const linkKeys = cols.flatMap((c) => ("field" in c && fieldType(c.field.type).storage === "link" ? [c.field.key] : []));
    const names = await cellNames(tx, actor.principal.workspaceId);
    const parents = new Map<Id, string | null>();
    const out: Cell[][] = [];
    let cursor: string | null = null;
    do {
      const page = await listUpTo(tx, actor, { boardIds: [board.id], filter: view.filter, sort, cursor }, PAGE);
      if (input.maxRows !== undefined && out.length + page.rows.length > input.maxRows)
        throw new DomainError("validation", `This view has more than ${input.maxRows.toLocaleString("en-GB")} records, too many for one file of this kind. Export it as CSV, or add a filter and export it in parts.`);
      // One read per link column, readable targets only.
      const links = linkKeys.length ? await readableLinkCells(tx, scope, defs, page.rows.map((r) => r.id), linkKeys, { limit: LINK_LIST_MAX }) : null;
      for (const rec of page.rows) out.push(await rowCells(tx, actor, scope, defs, cols, rec, names, parents, links?.get(rec.id)));
      cursor = page.nextCursor;
    } while (cursor);
    return { board, headers: cols.map((c) => c.label), rows: out };
  });
}

export interface ExportFile { fileName: string; contentType: string; body: Buffer; rowCount: number }

const CONTENT_TYPES: Record<SheetFormat, string> = {
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export async function exportView(actor: Actor, input: { board: string; view: ViewDefinition; format: SheetFormat; name?: string }): Promise<ExportFile> {
  if (input.format !== "csv" && input.format !== "xlsx") throw new DomainError("validation", "Export as csv or xlsx.");
  const t = await buildViewTable(actor, { ...input, maxRows: input.format === "xlsx" ? XLSX_MAX_ROWS : undefined });
  const base = (input.name ? `${t.board.name} - ${input.name}` : t.board.name).replace(/[\0-\x1f/\\:*?"<>|]/g, " ").trim().slice(0, 120) || "export";
  const body = input.format === "csv" ? writeCsv(t.headers, t.rows) : await writeXlsx(t.headers, t.rows, t.board.name);
  return { fileName: `${base}.${input.format}`, contentType: CONTENT_TYPES[input.format], body, rowCount: t.rows.length };
}
