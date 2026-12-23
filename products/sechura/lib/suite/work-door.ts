import { sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { pairedPeer } from "@codefox/shared/env";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { answers, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import {
  WORK_ITEMS_MAX, WORK_PLACES_MAX, workFinished, workMake, workPlaces, workRead,
  type WorkItem, type WorkMade, type WorkMakeAsk, type WorkPlaces, type WorkPlacesAsk, type WorkRead, type WorkReadAsk,
} from "@codefox/shared/suite/work-messages.ts";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { fieldReadOnly } from "@/lib/access/decision";
import type { admittedByFeed } from "@/lib/access/feed";
import { assignableOn } from "@/lib/ai/columns/prompt";
import { mayListClientAccounts } from "@/lib/clients/accounts";
import { env } from "@/lib/config/env";
import { commentOnRecord } from "@/lib/core/card/comments";
import { loadTypeDefs } from "@/lib/core/defs";
import { isDomainError } from "@/lib/core/errors";
import { createRecord } from "@/lib/core/records/commands";
import { registerWriteHook, type RecordChange } from "@/lib/core/records/hooks";
import { loadRecords } from "@/lib/core/records/rows";
import { rolesOf } from "@/lib/core/roles";
import type { Id } from "@/lib/core/types";
import { one, rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { readableWork } from "@/lib/fennec/work";
import { isUuid } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { addableBoard, admittedPampasActor as suiteActor, formFields } from "@/lib/pampas/boards";
import { staffPrincipalByEmail } from "@/lib/principals/by-email";
import { isDone } from "@/lib/suite-events/emit";

/**
 * Work asked for from another app becomes records, done as the person named in the question (found here by
 * address), with the board's own rules. What the customer wrote goes on the record as an internal update:
 * a client never sees it, and it can mention nobody.
 */
type Admitted = typeof admittedByFeed;

const PEERS = { communications: "CULPEO_SECHURA_SECRET", recall: "ARCTIC_SECHURA_SECRET" } as const satisfies Partial<Record<AppId, string>>;
type SourceApp = keyof typeof PEERS;
const isSource = (app: string): app is SourceApp => Object.hasOwn(PEERS, app);
const FROM: Record<SourceApp, string> = { communications: "a conversation in Support", recall: "a meeting" };

function peerOf(app: string): Peer | null {
  return isSource(app) ? pairedPeer(app, PEERS[app], { ...process.env, [PEERS[app]]: env()[PEERS[app]] }) : null;
}

/** `<@id>` is how an update names a person, so a stranger's words must not hold one. */
const plain = (s: string) => s.replace(/<@/g, "< @");

/** With a title alone. */
async function takesTitle(tx: Tx, scope: AccessScope, objectTypeId: Id): Promise<boolean> {
  const { fields, blocked } = formFields(scope, await loadTypeDefs(tx, objectTypeId));
  return !blocked.length && !fields.some((f) => f.required);
}

export async function placesFor(ask: WorkPlacesAsk, admitted?: Admitted): Promise<WorkPlaces> {
  const actor = await suiteActor(ask.viewerEmail, admitted);
  if (!actor) return { state: "no_access" };
  return withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const byType = new Map<Id, boolean>();
    const open = [];
    for (const b of scope.boards.values()) {
      if (!addableBoard(scope, b.id)) continue;
      if (!byType.has(b.objectTypeId)) byType.set(b.objectTypeId, await takesTitle(tx, scope, b.objectTypeId));
      if (byType.get(b.objectTypeId)) open.push(b);
    }
    // Only somebody who may see who the clients are is told whose address this is.
    const accounts = new Set<Id>();
    const { emails, companyIds } = ask.client;
    if (mayListClientAccounts(actor) && (emails.length || companyIds.length)) {
      const list = (xs: readonly string[]) => sql`ARRAY[${sql.join(xs.map((x) => sql`${x}`), sql`, `)}]::text[]`;
      for (const a of await rows<{ id: Id }>(tx, sql`
        SELECT a.id FROM client_account a WHERE a.workspace_id = ${actor.principal.workspaceId} AND a.archived_at IS NULL
          AND (a.fennec_company_id = ANY(${list(companyIds)})
            OR EXISTS (SELECT 1 FROM principal p WHERE p.client_account_id = a.id AND p.kind = 'client' AND p.deactivated_at IS NULL AND p.email = ANY(${list(emails)})))`)) accounts.add(a.id);
    }
    const theirs = open.filter((b) => b.clientAccountId && accounts.has(b.clientAccountId));
    const suggested = theirs.length === 1 ? theirs[0]! : null;
    return {
      state: "found",
      boards: open.sort((a, b) => Number(b === suggested) - Number(a === suggested) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .slice(0, WORK_PLACES_MAX).map((b) => ({ id: b.id, name: b.name.slice(0, 200) })),
      suggested: suggested?.id ?? null,
    };
  });
}

async function itemsOf(tx: Tx, actor: Actor, ids: readonly Id[], base: string): Promise<WorkItem[]> {
  if (!ids.length) return [];
  const { found } = await readableWork(tx, actor, sql`r.id = ANY(${`{${ids.join(",")}}`}::uuid[])`, base, { openOnly: false });
  return found;
}

/**
 * Its deadline, and the field that puts a record on somebody's My Work. What can't be given on this board
 * is `left` in words.
 */
async function handedOver(tx: Tx, scope: AccessScope, board: { id: Id; objectTypeId: Id }, ask: WorkMakeAsk): Promise<{ values: Record<string, unknown>; left: string }> {
  const { deadline, myWorkPeople } = rolesOf(await loadTypeDefs(tx, board.objectTypeId), scope.rules.hidden);
  const values: Record<string, unknown> = {};
  const left: string[] = [];
  if (ask.owner) {
    const field = myWorkPeople.find((f) => !fieldReadOnly(scope, f.id));
    const person = ask.owner.email ? await staffPrincipalByEmail(tx, scope.actor.principal.workspaceId, ask.owner.email) : undefined;
    const may = field && person && (await assignableOn(tx, board.id)).some((p) => p.id === person.id);
    if (may) values[field.key] = field.type === "person" ? person.id : [person.id];
    else left.push(`Given to ${ask.owner.name}.`);
  }
  if (ask.due) {
    const field = deadline.field;
    if (field?.type === "date" && !fieldReadOnly(scope, field.id)) values[field.key] = ask.due;
    else left.push(`Due ${ask.due}.`);
  }
  return { values, left: left.join(" ") };
}

export async function makeWork(ask: WorkMakeAsk, app: SourceApp, base: string, admitted?: Admitted): Promise<WorkMade> {
  const actor = await suiteActor(ask.viewerEmail, admitted);
  if (!actor) return { state: "no_access" };
  const ws = actor.principal.workspaceId;
  try {
    return await withCommandTx(async (tx): Promise<WorkMade> => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`work_source:${app}:${ask.source.id}:${ask.key}`}, 0))`);
      const before = await one<{ record_id: Id }>(tx, sql`
        SELECT record_id FROM work_source WHERE workspace_id = ${ws} AND app = ${app} AND source_id = ${ask.source.id} AND key = ${ask.key}`);
      let id = before?.record_id;
      if (!id) {
        const scope = await loadAccessScope(tx, actor);
        const board = addableBoard(scope, ask.boardId);
        if (!board || !(await takesTitle(tx, scope, board.objectTypeId))) return { state: "board_gone" };
        const ctx = { tx, actor, cause: "command" as const, causeRef: `suite:${app}:${ask.source.id}` };
        const { values, left } = await handedOver(tx, scope, board, ask);
        id = (await createRecord(ctx, { board: board.id, title: ask.title, values })).id;
        await commentOnRecord(ctx, { recordId: id, visibility: "internal", body: [`Made from ${FROM[app]}: ${ask.source.url}`, plain(left), plain(ask.details)].filter(Boolean).join("\n\n") });
        await tx.execute(sql`INSERT INTO work_source (workspace_id, app, source_id, key, record_id) VALUES (${ws}, ${app}, ${ask.source.id}, ${ask.key}, ${id})`);
      }
      const [item] = await itemsOf(tx, actor, [id], base);
      return item ? { state: "made", item } : { state: "board_gone" };
    });
  } catch (e) {
    // To the person asking, it is not a board for this.
    if (isDomainError(e)) return { state: "board_gone" };
    throw e;
  }
}

export async function readWork(ask: WorkReadAsk, app: SourceApp, base: string, admitted?: Admitted): Promise<WorkRead> {
  const actor = await suiteActor(ask.viewerEmail, admitted);
  if (!actor) return { state: "no_access" };
  return withReadSnapshot(async (tx) => {
    // Only what this app asked for: its secret is no way to read the rest of the workspace.
    const theirs = await rows<{ record_id: Id }>(tx, sql`
      SELECT DISTINCT record_id FROM work_source WHERE workspace_id = ${actor.principal.workspaceId} AND app = ${app}
        AND record_id = ANY(${`{${ask.ids.filter(isUuid).join(",")}}`}::uuid[]) LIMIT ${WORK_ITEMS_MAX}`);
    return { state: "found", items: await itemsOf(tx, actor, theirs.map((r) => r.record_id), base) };
  });
}

export const workPeers: Pick<SuiteDoorOptions, "secretOf" | "answers"> = {
  secretOf: (from) => (isSource(from) ? env()[PEERS[from]] : null),
  answers: [
    answers(workPlaces, (ask) => placesFor(ask)),
    answers(workMake, (ask, from) => makeWork(ask, from as SourceApp, env().BASE_URL)),
    answers(workRead, (ask, from) => readWork(ask, from as SourceApp, env().BASE_URL)),
  ],
};

/** The worker reads what the status is by then, and tells. */
async function workMoved(tx: Tx, change: RecordChange): Promise<void> {
  if (!change.before || !change.touchedFieldIds.length) return;
  const status = rolesOf(await loadTypeDefs(tx, change.record.objectTypeId)).status;
  if (!status || !change.touchedFieldIds.includes(status.id)) return;
  if (await one(tx, sql`SELECT 1 FROM work_source WHERE record_id = ${change.record.id} LIMIT 1`))
    // Tried for about two days: the other app may be off for a while.
    await enqueueJob(tx, "work.tell", { recordId: change.record.id }, { maxAttempts: 15 });
}

/** Only when that is not what the app last heard. */
export async function tellWork(recordId: Id, opts: { fetchImpl?: typeof fetch } = {}): Promise<void> {
  // Read again after each telling: the record may have moved while the other app was answering.
  for (let round = 0; round < 5; round++) {
    const owed = await withReadSnapshot(async (tx) => {
      const at = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM record_index WHERE id = ${recordId}`);
      const defs = at && (await loadTypeDefs(tx, at.object_type_id));
      const [record] = defs ? await loadRecords(tx, defs, [recordId]) : [];
      if (!defs || !record) return [];
      const done = isDone(defs, record.row);
      return (await rows<{ app: string; source_id: string; key: string }>(tx, sql`
        SELECT app, source_id, key FROM work_source WHERE record_id = ${recordId} AND told_done <> ${done}`)).map((r) => ({ ...r, done }));
    });
    if (!owed.length) return;
    for (const { app, source_id, key, done } of owed) {
      const peer = peerOf(app);
      // Not connected any more: nobody to tell.
      if (!peer) return;
      const said = await suiteCall(workFinished, { sourceId: source_id, itemId: recordId, done }, { from: "sechura", to: app as SourceApp, peer, timeoutMs: 10_000, fetchImpl: opts.fetchImpl });
      if (!said.ok) throw new Error(`work.finished to ${app}: ${said.why}`);
      await withCommandTx((tx) => tx.execute(sql`
        UPDATE work_source SET told_done = ${done} WHERE app = ${app} AND source_id = ${source_id} AND key = ${key} AND record_id = ${recordId}`));
    }
  }
}

const g = globalThis as unknown as { __sechuraWorkHook?: () => void };
export function registerWorkHook(): void {
  g.__sechuraWorkHook ??= registerWriteHook(workMoved);
}
