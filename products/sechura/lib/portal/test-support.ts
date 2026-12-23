import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { applyNow } from "@/lib/changesets/proposals";
import type { ConfigOp } from "@/lib/changesets/ops";
import type { Id } from "@/lib/core/types";
import { withCommandTx } from "@/lib/db/tx";
import { drainJobs } from "@/lib/test/jobs";
import { addField } from "@/lib/core/schema/commands";
import { lockForWrite, setRecordClientAccount } from "@/lib/core/records/commands";
import { ident } from "@/lib/core/ddl/manager";
import { appendRecordEvent } from "@/lib/core/records/events";
import { runWriteHooks } from "@/lib/core/records/hooks";
import { loadRecords } from "@/lib/core/records/rows";
import { fieldByKey, loadTypeDefs } from "@/lib/core/defs";
import type { ObjectTypeDef } from "@/lib/core/types";
import { resetDb } from "@/lib/test/db";
import { defsOf, makeBoard, makeClient, makeClientAccount, makePrincipal, makeStatus, makeType, run, seedWorkspace, type Seed } from "@/lib/test/factories";
import { withPortalRead, type PortalActor } from "./contract";

/**
 * The ordinary command, run by an admin. It refuses a same-account edge the move would break, so a test
 * that needs such a state uses `forceAccount`.
 */
export async function setAccount(seed: Seed, recordId: Id, accountId: Id | null): Promise<void> {
  await run(seed.admin, (ctx) => setRecordClientAccount(ctx, { recordId, clientAccount: accountId }));
}

/**
 * A state the command refuses, written exactly as it writes an account change but with no check: the
 * projection never trusts the rule.
 */
export async function forceAccount(seed: Seed, recordId: Id, accountId: Id | null): Promise<void> {
  await withCommandTx(async (tx) => {
    const ctx = { tx, actor: seed.system };
    const { defs, rec } = await lockForWrite(ctx, recordId);
    await tx.execute(sql`UPDATE ${ident(defs.tableName)} SET client_account_id = ${accountId}, version = version + 1 WHERE id = ${recordId}`);
    const eventId = await appendRecordEvent(tx, {
      workspaceId: rec.row.workspaceId, recordId, boardId: rec.row.boardId, kind: "updated", actor: seed.system,
      cause: "command", causeRef: null, recordVersion: rec.row.version + 1,
      fields: [{ attr: "client_account_id", before: rec.row.clientAccountId, after: accountId }],
    });
    const [after] = await loadRecords(tx, defs, [recordId]);
    await runWriteHooks(tx, {
      kind: "updated", actor: seed.system, record: after!.row, before: rec.row, eventId,
      touchedFieldIds: [], linkDelta: { added: [], removed: [] },
    });
  });
}

export interface World {
  seed: Seed; staff: Actor;
  job: ObjectTypeDef; site: ObjectTypeDef; product: ObjectTypeDef;
  a: { id: Id }; b: { id: Id };
  ca: PortalActor; ca2: PortalActor; cb: PortalActor;
}

export async function world(): Promise<World> {
  await resetDb();
  const seed = await seedWorkspace();
  const staff = await makePrincipal(seed, { name: "Sam Staff" });
  const product = await makeType(seed, "product", "PRD", [
    { key: "price", name: "Price", type: "number" },
    { key: "cost", name: "Cost", type: "number" },
  ]);
  const site = await makeType(seed, "site", "SIT", [{ key: "address", name: "Address", type: "text" }]);
  const job = await makeType(seed, "job", "JOB", [
    { key: "notes", name: "Notes", type: "text" },
    { key: "secret", name: "Internal notes", type: "text" },
    { key: "hours", name: "Hours", type: "number" },
    { key: "client_visible", name: "Client visible", type: "checkbox" },
    { key: "owner", name: "Owner", type: "person" },
    { key: "site", name: "Site", type: "link", options: { targetObjectTypeId: site.id, many: false, sameAccount: true } },
    { key: "products", name: "Products", type: "link", options: { targetObjectTypeId: product.id } },
  ]);
  await makeStatus(seed, job.id, "status", [{ key: "todo" }, { key: "done", category: "done" }]);
  await withCommandTx(async (tx) => {
    const siteLink = fieldByKey(await loadTypeDefs(tx, job.id), "site")!;
    await addField(tx, seed.system, { objectTypeId: site.id, key: "jobs", name: "Jobs", type: "link", options: { targetObjectTypeId: job.id, inverseOf: siteLink.id } });
    await addField(tx, seed.system, { objectTypeId: site.id, key: "job_hours", name: "Job hours", type: "rollup", options: { via: "jobs", sourceField: "hours", agg: "sum" } });
  });
  for (const [t, k] of [[job, "jobs"], [job, "jobs_internal"], [site, "sites"], [product, "catalogue"]] as const) await makeBoard(seed, t.id, k);
  const a = await makeClientAccount(seed, { key: "acme", name: "Acme" });
  const b = await makeClientAccount(seed, { key: "bolt", name: "Bolt" });
  const ca = (await makeClient(seed, a, { name: "Ann at Acme" })).portal;
  const ca2 = (await makeClient(seed, a, { name: "Al at Acme" })).portal;
  const cb = (await makeClient(seed, b, { name: "Ben at Bolt" })).portal;
  await configure(seed.admin,
    { op: "set_board_reference", board: "catalogue", reference: true },
    { op: "set_board_portal", board: "catalogue", set: { enabled: true, exposure: { all: [] }, fields: ["price"] } },
    { op: "set_board_portal", board: "jobs", set: {
      enabled: true, exposure: { op: "eq", left: { field: "client_visible" }, right: true },
      fields: ["notes", "hours", "status", "owner", "site", "products"], actions: ["comment"],
    } },
    { op: "set_board_portal", board: "sites", set: { enabled: true, exposure: { all: [] }, fields: ["address", "jobs", "job_hours"] } },
  );
  return { seed, staff, job: await defsOf(job.id), site: await defsOf(site.id), product: await defsOf(product.id), a, b, ca, ca2, cb };
}

export const fid = (d: ObjectTypeDef, key: string) => d.fields.find((f) => f.key === key)!.id;

/** In the app, then every rebuild it queued. */
export async function configure(who: Actor, ...operations: ConfigOp[]): Promise<void> {
  await applyNow(who, { operations });
  await drainJobs();
}

/** Read as wl_portal through withPortalRead. */
export async function portalView(actor: PortalActor) {
  return withPortalRead(actor, async (tx) => {
    const q = async <T>(s: ReturnType<typeof sql>) => (await tx.execute(s)) as unknown as T[];
    return {
      records: await q<{ record_id: Id; title: string; values: Record<string, unknown>; reference: boolean }>(sql`
        SELECT record_id, title, "values", reference FROM portal_record ORDER BY title`),
      values: await q<{ record_id: Id; field_id: Id; value: unknown }>(sql`SELECT record_id, field_id, value FROM portal_value ORDER BY record_id, field_id`),
      links: await q<{ record_id: Id; field_id: Id; target_id: Id; target_reference: boolean }>(sql`
        SELECT record_id, field_id, target_id, target_reference FROM portal_link ORDER BY record_id, field_id, position`),
      comments: await q<{ record_id: Id; body: string; author_name: string }>(sql`SELECT record_id, body, author_name FROM portal_comment ORDER BY created_at`),
      history: await q<{ record_id: Id; field_id: Id | null; attr: string | null; before: unknown; after: unknown }>(sql`
        SELECT record_id, field_id, attr, before, after FROM portal_event_field ORDER BY event_id, event_field_id`),
      boards: await q<{ board_id: Id; live: number | null }>(sql`SELECT board_id, live FROM portal_generation ORDER BY board_id`),
    };
  });
}
