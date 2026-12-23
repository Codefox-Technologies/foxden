import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { isDomainError } from "@/lib/core/errors";
import type { Operand } from "@/lib/core/query/ast";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { loadTypeDefs } from "@/lib/core/defs";
import { rows, type Tx } from "@/lib/db/tx";
import { conditionNames } from "@/lib/changesets/views";
import { validateWidget, type StoredDefinition } from "./model";
import type { WidgetKind } from "./types";

/**
 * A widget's stored filter holds stage and choice ids and its operands name fields, so a conversion can
 * silently falsify it (the widget reads 0). One that would is refused unless the change set acknowledges
 * it: the widget is then marked stale and shows the fixed BROKEN message until its owner re-saves it.
 */
export interface WidgetDependent {
  widgetId: Id;
  title: string;
  dashboardId: Id;
  dashboardName: string;
  ownerId: Id;
  visibility: "personal" | "workspace";
  kind: WidgetKind;
  definition: StoredDefinition;
}

/** Outside its filter, on its own types. */
function operandFields(d: StoredDefinition): string[] {
  const x = d as unknown as Record<string, unknown>;
  const f = (o: unknown) => (o && typeof o === "object" && "field" in (o as Operand) ? [(o as { field: string }).field] : []);
  return [
    ...f(x.metric), ...f(x.groupBy),
    ...(Array.isArray(x.columns) ? (x.columns as string[]) : []),
    ...["statusField", "dateField", "endField", "personField", "effortField", "assigneeField"].flatMap((k) => (typeof x[k] === "string" ? [x[k] as string] : [])),
  ];
}

/** Live widgets whose source spans `typeId`, or a type linking to it, and that name `fieldKey` of `typeId`. */
export async function widgetDependentsOf(tx: Tx, workspaceId: Id, typeId: Id, fieldKey: string): Promise<WidgetDependent[]> {
  const ws = await rows<{ id: Id; title: string; kind: WidgetKind; definition: StoredDefinition; dashboard_id: Id; dashboard_name: string; owner_id: Id; visibility: "personal" | "workspace" }>(tx, sql`
    SELECT w.id, w.title, w.kind, w.definition, d.id AS dashboard_id, d.name AS dashboard_name, d.owner_id, d.visibility
    FROM dashboard_widget w JOIN dashboard d ON d.id = w.dashboard_id
    WHERE d.workspace_id = ${workspaceId} AND d.archived_at IS NULL`);
  const defsCache = new Map<Id, ObjectTypeDef>();
  const defsOf = async (id: Id) => defsCache.get(id) ?? defsCache.set(id, await loadTypeDefs(tx, id)).get(id)!;
  const out: WidgetDependent[] = [];
  for (const w of ws) {
    const compiled = w.definition.source?.compiled ?? {};
    let names = false;
    for (const t of Object.keys(compiled)) {
      const defs = await defsOf(t);
      if (conditionNames(compiled[t] ?? w.definition.source.filter, defs, typeId, fieldKey)) names = true;
      if (t === typeId && operandFields(w.definition).includes(fieldKey)) names = true;
      if (names) break;
    }
    if (names) out.push({
      widgetId: w.id, title: w.title, dashboardId: w.dashboard_id, dashboardName: w.dashboard_name,
      ownerId: w.owner_id, visibility: w.visibility, kind: w.kind, definition: w.definition,
    });
  }
  return out;
}

/** As its owner, against the post-change definitions: a problem, or null. */
export async function revalidateWidget(tx: Tx, d: WidgetDependent): Promise<string | null> {
  try {
    const owner = await loadActor(tx, d.ownerId);
    const scope = await loadAccessScope(tx, owner);
    const { compiled: _c, ...source } = d.definition.source;
    await validateWidget(tx, scope, d.kind, { ...d.definition, source });
    return null;
  } catch (e) {
    // The owner losing a board is not this conversion's doing.
    if (isDomainError(e) && e.code === "validation") return e.message;
    return null;
  }
}

/** They own it, or it is shared with them. */
export function namedTo(proposer: Actor, d: WidgetDependent): boolean {
  return d.ownerId === proposer.principal.id || (d.visibility === "workspace" && proposer.principal.kind === "member");
}

export async function markWidgetsStale(tx: Tx, widgetIds: Id[]): Promise<void> {
  if (!widgetIds.length) return;
  await tx.execute(sql`
    UPDATE dashboard_widget SET definition = definition || '{"stale": true}'::jsonb, updated_at = now()
    WHERE id = ANY(ARRAY[${sql.join(widgetIds.map((id) => sql`${id}`), sql`, `)}]::uuid[])`);
}
