import { sql, type SQL } from "drizzle-orm";
import {
  FENNEC_WORK_MAX,
  FENNEC_WORK_PEOPLE_MAX,
  FENNEC_DELIVERED_MAX,
  type FennecDealWorkRequest,
  type FennecDealWorkResponse,
  type FennecDeliveredRequest,
  type FennecDeliveredResponse,
  type FennecWorkRecord,
  type FennecWorkRequest,
  type FennecWorkResponse,
} from "@codefox/shared/contracts/fennec-sechura.ts";
import { loadActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { admittedByFeed } from "@/lib/access/feed";
import { recordReadPredicate } from "@/lib/access/predicate";
import { mayListClientAccounts } from "@/lib/clients/accounts";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefs } from "@/lib/core/defs";
import { reachableTypes } from "@/lib/core/inbox/readable";
import { dueExpr } from "@/lib/core/mywork/my-work";
import { rolesOf } from "@/lib/core/roles";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { staffPrincipalByEmail } from "@/lib/principals/by-email";

/**
 * A client's open work for Fennec's cards, read as the person looking, who is found by email among the
 * staff here. Their access here decides everything: no place in this workspace, or no right to see client
 * accounts, answers `no_access` before the company is looked at, so it says nothing about who is a client.
 * Every record passes `recordReadPredicate`. Read only, on the `suite` channel.
 */
/** Read-only, or null when they have no place here. */
async function viewerOf(tx: Tx, email: string): Promise<Actor | null> {
  const ws = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
  if (!ws) return null;
  const p = await staffPrincipalByEmail(tx, ws.id, email);
  if (!p || p.deactivatedAt) return null;
  return loadActor(tx, p.id, { channel: "suite", recentAuth: false, credentialId: null, scope: "read" });
}

/** `base`: this install's own address. */
export async function clientWork(input: FennecWorkRequest, base: string, admitted: typeof admittedByFeed = admittedByFeed): Promise<FennecWorkResponse> {
  const actor = await withReadSnapshot((tx) => viewerOf(tx, input.viewerEmail));
  if (!actor || !mayListClientAccounts(actor) || !(await admitted(actor.principal.id, actor.principal.kind))) return { state: "no_access" };
  return withReadSnapshot((tx) => workFor(tx, actor, input.companyId, base));
}

async function workFor(tx: Tx, actor: Actor, companyId: string, base: string): Promise<FennecWorkResponse> {
  const ws = actor.principal.workspaceId;
  const account = await one<{ id: Id; name: string }>(tx, sql`
    SELECT id, name FROM client_account WHERE workspace_id = ${ws} AND fennec_company_id = ${companyId} AND archived_at IS NULL`);
  if (!account) return { state: "unlinked" };
  const { found, total } = await readableWork(tx, actor, sql`r.client_account_id = ${account.id}::uuid`, base, { openOnly: true });
  found.sort((a, b) => (a.due ?? "9999") < (b.due ?? "9999") ? -1 : (a.due ?? "9999") > (b.due ?? "9999") ? 1 : a.title.localeCompare(b.title, "en-GB", { numeric: true }));
  const records = found.slice(0, FENNEC_WORK_MAX).map(asFennecReads);
  return { state: "linked", account: account.name, records, more: total - records.length };
}

/**
 * Every record a run started by the deal's event created, finished ones included. It also says how many
 * the viewer may not open, and nothing of what or where they are.
 */
export async function dealWork(input: FennecDealWorkRequest, base: string, admitted: typeof admittedByFeed = admittedByFeed): Promise<FennecDealWorkResponse> {
  const actor = await withReadSnapshot((tx) => viewerOf(tx, input.viewerEmail));
  if (!actor || !mayListClientAccounts(actor) || !(await admitted(actor.principal.id, actor.principal.kind))) return { state: "no_access" };
  return withReadSnapshot(async (tx) => {
    const origin = JSON.stringify({ app: "fennec", type: "deal", id: input.dealId });
    const made = await rows<{ id: Id; type: Id }>(tx, sql`
      SELECT DISTINCT x.id, x.object_type_id AS type
      FROM automation_run ar JOIN effect e ON e.run_id = ar.id JOIN record_index x ON x.id = (e.output->>'createdRecordId')::uuid
      WHERE ar.workspace_id = ${actor.principal.workspaceId} AND ar.event->'origin'->>'id' = ${input.dealId}
        AND ar.event->'origin' = ${origin}::jsonb AND e.output ? 'createdRecordId'`);
    if (!made.length) return { state: "found", records: [], hidden: 0 };
    const ids = sql`ARRAY[${sql.join(made.map((m) => sql`${m.id}`), sql`, `)}]::uuid[]`;
    const { found, total } = await readableWork(tx, actor, sql`r.id = ANY(${ids})`, base, { openOnly: false });
    // One made and since archived is not counted as one they may not open.
    let live = 0;
    for (const type of new Set(made.map((m) => m.type))) {
      const { tableName } = await loadTypeDefs(tx, type);
      live += (await one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM ${ident(tableName)} r WHERE r.id = ANY(${ids}) AND r.archived_at IS NULL`))!.n;
    }
    // Ids are made in time order: the project first.
    found.sort((a, b) => (a.id < b.id ? -1 : 1));
    return { state: "found", records: found.slice(0, FENNEC_WORK_MAX).map(asFennecReads), hidden: live - total };
  });
}

/**
 * What was finished for a client since a day, for whoever renews them in Fennec: the records of the account linked to
 * the company that stand at a done stage and came to it since then, counted and the latest named, with how much is open
 * and how much of that is late. As the person looking, by `clientWork`'s rules; a type whose status they may not see
 * says nothing about being finished.
 */
export async function deliveredWork(input: FennecDeliveredRequest, base: string, admitted: typeof admittedByFeed = admittedByFeed): Promise<FennecDeliveredResponse> {
  const actor = await withReadSnapshot((tx) => viewerOf(tx, input.viewerEmail));
  if (!actor || !mayListClientAccounts(actor) || !(await admitted(actor.principal.id, actor.principal.kind))) return { state: "no_access" };
  return withReadSnapshot(async (tx) => {
    const ws = actor.principal.workspaceId;
    const account = await one<{ id: Id }>(tx, sql`
      SELECT id FROM client_account WHERE workspace_id = ${ws} AND fennec_company_id = ${input.companyId} AND archived_at IS NULL`);
    if (!account) return { state: "unlinked" };
    const scope = await loadAccessScope(tx, actor);
    const tz = (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${ws}`))?.timezone ?? "Europe/London";
    let [finished, open, late] = [0, 0, 0];
    const latest: Array<{ id: Id; title: string; at: string }> = [];
    for (const d of await reachableTypes(tx, scope)) {
      const { status, deadline } = rolesOf(d, scope.rules.hidden);
      if (!status) continue;
      const stages = d.stages.get(status.id) ?? [];
      const of = (...categories: string[]) => sql`ARRAY[${sql.join(stages.filter((s) => categories.includes(s.category)).map((s) => sql`${s.id}`), sql`, `)}]::uuid[]`;
      const column = sql`r.${ident(status.columnName!)}`;
      const theirs = sql`${ident(d.tableName)} r WHERE r.archived_at IS NULL AND r.client_account_id = ${account.id}::uuid AND ${recordReadPredicate(scope, d, "r")}`;
      const still = (await one<{ open: number; late: number }>(tx, sql`
        SELECT count(*)::int AS open, (count(*) FILTER (WHERE x.due < (now() AT TIME ZONE ${tz})::date::text))::int AS late
        FROM (SELECT ${dueExpr(deadline.field ?? undefined, tz)} AS due FROM ${theirs} AND (${column} IS NULL OR ${column} <> ALL(${of("done", "cancelled")}))) x`))!;
      open += still.open;
      late += still.late;
      // When it came to the stage it stands at: its last move there, or, made there, its first event.
      const done = await rows<{ id: Id; title: string; at: unknown; total: number }>(tx, sql`
        SELECT x.id, x.title, x.at, (count(*) OVER ())::int AS total FROM (
          SELECT r.id, r.title, (SELECT max(e.created_at) FROM record_event e WHERE e.record_id = r.id AND (e.kind = 'created' OR EXISTS (
            SELECT 1 FROM record_event_field ef WHERE ef.event_id = e.id AND ef.field_id = ${status.id} AND ef.after = to_jsonb(${column})))) AS at
          FROM ${theirs} AND ${column} = ANY(${of("done")})) x
        WHERE x.at >= ${input.since}::timestamptz ORDER BY x.at DESC, x.id LIMIT ${FENNEC_DELIVERED_MAX}`);
      finished += done[0]?.total ?? 0;
      latest.push(...done.map((r) => ({ id: r.id, title: r.title.slice(0, 500), at: toDate(r.at)!.toISOString() })));
    }
    latest.sort((a, b) => (a.at < b.at ? 1 : -1));
    return { state: "linked", finished, open, late, latest: latest.slice(0, FENNEC_DELIVERED_MAX).map((r) => ({ ...r, url: `${base.replace(/\/+$/, "")}/records/${r.id}` })) };
  });
}

const asFennecReads = ({ done: _, ...record }: FennecWorkRecord & { done: boolean }): FennecWorkRecord => record;

/** Only those the actor may read; `total` counts past the cap. */
export async function readableWork(tx: Tx, actor: Actor, which: SQL, base: string, opts: { openOnly: boolean }): Promise<{ found: Array<FennecWorkRecord & { done: boolean }>; total: number }> {
  const ws = actor.principal.workspaceId;
  const scope = await loadAccessScope(tx, actor);
  const tz = (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${ws}`))?.timezone ?? "Europe/London";
  const found: Array<FennecWorkRecord & { done: boolean }> = [];
  let total = 0;
  for (const d of await reachableTypes(tx, scope)) {
    // Only fields the viewer can see give a record its stage, due date and people.
    const roles = rolesOf(d, scope.rules.hidden);
    const status = roles.status;
    const stages = status ? d.stages.get(status.id) ?? [] : [];
    const closed = stages.filter((s) => s.category === "done" || s.category === "cancelled").map((s) => s.id);
    const conds: SQL[] = [sql`r.archived_at IS NULL`, which, recordReadPredicate(scope, d, "r")];
    if (opts.openOnly && status && closed.length)
      conds.push(sql`(r.${ident(status.columnName!)} IS NULL OR r.${ident(status.columnName!)} <> ALL(ARRAY[${sql.join(closed.map((s) => sql`${s}`), sql`, `)}]::uuid[]))`);
    const single = roles.myWorkPeople.filter((f) => f.type === "person");
    const many = roles.myWorkPeople.filter((f) => f.type !== "person");
    const holders: SQL[] = [];
    if (single.length) holders.push(sql`SELECT unnest(ARRAY[${sql.join(single.map((f) => sql`r.${ident(f.columnName!)}`), sql`, `)}]::uuid[]) AS id`);
    if (many.length) holders.push(sql`SELECT mw.value AS id FROM record_multi mw WHERE mw.record_id = r.id AND mw.field_id IN (${sql.join(many.map((f) => sql`${f.id}::uuid`), sql`, `)})`);
    const people = holders.length
      ? sql`ARRAY(SELECT p.name FROM principal p WHERE p.id IN (${sql.join(holders, sql` UNION `)}) ORDER BY lower(p.name), p.id LIMIT ${FENNEC_WORK_PEOPLE_MAX})`
      : sql`ARRAY[]::text[]`;
    const got = await rows<{ id: Id; title: string; board_id: Id; due: string | null; stage: Id | null; people: string[]; total: number }>(tx, sql`
      SELECT r.id, r.title, r.board_id, ${dueExpr(roles.deadline.field ?? undefined, tz)} AS due,
             ${status ? sql`r.${ident(status.columnName!)}` : sql`NULL::uuid`} AS stage, ${people} AS people, (count(*) OVER ())::int AS total
      FROM ${ident(d.tableName)} r WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY 4 NULLS LAST, r.id LIMIT ${FENNEC_WORK_MAX}`);
    total += got[0]?.total ?? 0;
    for (const r of got) {
      found.push({
        id: r.id,
        // The contract's limits; titles, names and labels have none here.
        title: r.title.slice(0, 500),
        // Only when the viewer holds the board.
        board: scope.grants.has(r.board_id) ? scope.boards.get(r.board_id)?.name.slice(0, 200) ?? null : null,
        stage: stages.find((s) => s.id === r.stage)?.label.slice(0, 200) ?? null,
        done: stages.find((s) => s.id === r.stage)?.category === "done",
        people: r.people.map((name) => name.slice(0, 200)).filter(Boolean),
        due: r.due,
        url: `${base.replace(/\/+$/, "")}/records/${r.id}`,
      });
    }
  }
  return { found, total };
}
