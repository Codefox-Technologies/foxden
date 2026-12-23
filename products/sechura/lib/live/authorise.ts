import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { hiddenSets } from "@/lib/core/computed/sources";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { loadTypeDefs } from "@/lib/core/defs";
import { loadRecords } from "@/lib/core/records/rows";
import type { Id } from "@/lib/core/types";
import { isUuid } from "@/lib/ids";
import { rows, withReadSnapshot, type Tx } from "@/lib/db/tx";

/**
 * What each subscriber may read NOW, through the same access decision as every other read, in one snapshot
 * taken after the events committed. A subscriber whose session or principal is dead reads nothing.
 */
export interface SubscriberRef { key: string; sessionHash: string; principalId: Id; workspaceId: Id }

export interface SubscriberView {
  live: boolean;
  boards: Set<Id>;
  /** The board id to show, or null when the board itself is hidden (a participant grant). */
  readable: Map<Id, Id | null>;
  /**
   * Events this subscriber may NOT learn happened: a derived event from a source they can't read, and one
   * whose every change is to a field hidden from them.
   */
  hiddenEvents: Set<string>;
  /** A stream resyncs when the fingerprint changes. */
  rules: string;
  /**
   * Link events whose other record this subscriber can't read: told as a plain "updated", so the stream
   * never says a record was linked to something they can't see.
   */
  maskedLinkEvents: Set<string>;
  /** So presence never names one. */
  hiddenFields: ReadonlySet<Id>;
}

export async function authorise(
  subs: SubscriberRef[], recordIds: Id[], derivedEventIds: string[] = [], eventIds: string[] = [], linkEventIds: string[] = [],
): Promise<Map<string, SubscriberView>> {
  return withReadSnapshot((tx) => authoriseIn(tx, subs, recordIds, derivedEventIds, eventIds, linkEventIds));
}

/** The other end of each edge. */
async function linkEventTargets(tx: Tx, eventIds: string[]): Promise<Map<string, Id[]>> {
  const out = new Map<string, Id[]>(eventIds.map((e) => [e, []]));
  if (!eventIds.length) return out;
  for (const r of await rows<{ event_id: string; before: unknown; after: unknown }>(tx, sql`
    SELECT event_id::text, before, after FROM record_event_field
    WHERE event_id = ANY(ARRAY[${sql.join(eventIds.map((e) => sql`${e}`), sql`, `)}]::bigint[]) AND field_id IS NOT NULL`)) {
    for (const v of [r.before, r.after].flatMap((x) => (Array.isArray(x) ? x : [x])))
      if (typeof v === "string" && isUuid(v)) out.get(r.event_id)!.push(v);
  }
  return out;
}

async function authoriseIn(
  tx: Tx, subs: SubscriberRef[], recordIds: Id[], derivedEventIds: string[], eventIds: string[], linkEventIds: string[],
): Promise<Map<string, SubscriberView>> {
  const out = new Map<string, SubscriberView>();
  if (!subs.length) return out;
  const sessions = new Set((await rows<{ id: string }>(tx, sql`
    SELECT s.id FROM session s JOIN principal p ON p.id = s.principal_id
    WHERE s.id = ANY(ARRAY[${sql.join(subs.map((s) => sql`${s.sessionHash}`), sql`, `)}]::text[])
      AND s.expires_at > now() AND p.deactivated_at IS NULL AND p.kind IN ('member', 'guest')`)).map((r) => r.id));

  // Each subscriber's answer for them is the same canReadRecord as for the changed records.
  const linkTargets = await linkEventTargets(tx, [...new Set(linkEventIds)]);
  // Only records of the subscribers' own workspaces are even looked up.
  const ids = [...new Set([...recordIds, ...[...linkTargets.values()].flat()])];
  const workspaces = [...new Set(subs.map((s) => s.workspaceId))];
  const views: Array<ReturnType<typeof recordAccessView> & { workspaceId: Id }> = [];
  if (ids.length) {
    const byType = new Map<Id, { workspaceId: Id; ids: Id[] }>();
    for (const r of await rows<{ id: Id; object_type_id: Id; workspace_id: Id }>(tx, sql`
      SELECT id, object_type_id, workspace_id FROM record_index
      WHERE id = ANY(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[])
        AND workspace_id = ANY(ARRAY[${sql.join(workspaces.map((w) => sql`${w}`), sql`, `)}]::uuid[])`)) {
      const t = byType.get(r.object_type_id) ?? { workspaceId: r.workspace_id, ids: [] };
      t.ids.push(r.id);
      byType.set(r.object_type_id, t);
    }
    for (const [typeId, t] of byType) {
      const defs = await loadTypeDefs(tx, typeId);
      for (const l of await loadRecords(tx, defs, t.ids)) views.push({ ...recordAccessView(defs, l.row), workspaceId: t.workspaceId });
    }
  }

  // Shown only if the subscriber passes the set check on BOTH sides of EVERY computed field it changed; one
  // with no provenance rows fails closed.
  const derived = [...new Set(derivedEventIds)];
  const sidesOf = new Map<string, string[]>(derived.map((e) => [e, []]));
  if (derived.length) {
    for (const r of await rows<{ event_id: string; before_set: string | null; after_set: string | null }>(tx, sql`
      SELECT event_id::text, before_set::text, after_set::text FROM computed_event_source
      WHERE event_id = ANY(ARRAY[${sql.join(derived.map((e) => sql`${e}`), sql`, `)}]::bigint[])`)) {
      sidesOf.get(r.event_id)!.push(...[r.before_set, r.after_set].filter((x): x is string => x !== null));
    }
  }

  // A NULL field is an attribute (title, board, parent…). Read only if some subscriber has hidden fields.
  let changedBy: Map<string, Array<Id | null>> | null = null;
  const changes = async () => {
    if (changedBy) return changedBy;
    changedBy = new Map();
    const evs = [...new Set(eventIds)];
    if (evs.length) for (const r of await rows<{ event_id: string; field_id: Id | null }>(tx, sql`
      SELECT event_id::text, field_id FROM record_event_field
      WHERE event_id = ANY(ARRAY[${sql.join(evs.map((e) => sql`${e}`), sql`, `)}]::bigint[])`)) {
      changedBy.set(r.event_id, [...(changedBy.get(r.event_id) ?? []), r.field_id]);
    }
    return changedBy;
  };

  const perPrincipal = new Map<Id, { boards: Set<Id>; readable: Map<Id, Id | null>; hiddenEvents: Set<string>; rules: string; maskedLinkEvents: Set<string>; hiddenFields: ReadonlySet<Id> }>();
  for (const s of subs) {
    if (!sessions.has(s.sessionHash)) {
      out.set(s.key, { live: false, boards: new Set(), readable: new Map(), hiddenEvents: new Set(), rules: "", maskedLinkEvents: new Set(), hiddenFields: new Set() });
      continue;
    }
    let v = perPrincipal.get(s.principalId);
    if (!v) {
      const actor: Actor = await loadActor(tx, s.principalId, { channel: "ui" });
      const scope = await loadAccessScope(tx, actor);
      const readable = new Map<Id, Id | null>();
      for (const rv of views) {
        if (rv.workspaceId === s.workspaceId && canReadRecord(scope, rv)) readable.set(rv.id, scope.grants.has(rv.boardId) ? rv.boardId : null);
      }
      const hiddenEvents = new Set<string>();
      if (derived.length) {
        const hidden = await hiddenSets(tx, scope, [...sidesOf.values()].flat());
        for (const [e, sides] of sidesOf) if (!sides.length || sides.some((x) => hidden.has(x))) hiddenEvents.add(e);
      }
      if (scope.rules.hidden.size && eventIds.length) {
        for (const [e, fields] of await changes()) if (fields.length && fields.every((f) => f !== null && scope.rules.hidden.has(f))) hiddenEvents.add(e);
      }
      // With no readable record at the other end (or none recorded): masked, fail closed.
      const maskedLinkEvents = new Set([...linkTargets].filter(([, t]) => !t.some((id) => readable.has(id))).map(([e]) => e));
      v = { boards: new Set(scope.grants.keys()), readable, hiddenEvents, rules: scope.rules.fingerprint, maskedLinkEvents, hiddenFields: new Set(scope.rules.hidden.keys()) };
      perPrincipal.set(s.principalId, v);
    }
    out.set(s.key, { live: true, ...v });
  }
  return out;
}
