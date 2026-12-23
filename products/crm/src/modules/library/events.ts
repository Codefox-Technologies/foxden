import { asc, eq, sql } from "drizzle-orm";
import { buildFennecCompanyEvent, buildFennecCompanyMerged, type FennecCompany, type FennecCompanyEvent } from "@codefox/shared/contracts/library-fennec.ts";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { appSettings, companies, companyAliases, deals, jobOutbox } from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { clientDocumentSettings, clientDocumentsHome } from "@/modules/settings/registry";
import { libraryOrgId } from "./pair";
import { sendCompanyEvent } from "./send";

/**
 * Nothing is sent while Library is not connected. A created event says a company is now a client by
 * `client_spaces_for`, once per company (its job's idempotency key). Renamed and merged are sent whatever
 * that setting says, since a space may have been made by hand; Library ignores a company it has no space
 * for. Each is a job queued in the transaction of the company write, so a company is made whether or not
 * Library is up. The event id is fixed when it is queued, so a retry is the same event and Library absorbs
 * it. Aliases ride along so Library finds a space made by hand under another name before it makes one.
 */

const COMPANY_EVENT_JOB = "library.company_event" as const;

type CompanyEventPayload =
  | { eventId: string; type: "created" | "renamed"; companyId: string }
  | { eventId: string; type: "merged"; companyId: string; companyName: string; intoId: string };

/** The contract's bounds (`library-fennec.ts`). */
const MAX_ALIASES = 50;
const MAX_NAME = 300;

/**
 * Aliases trimmed, each once (case aside), never its own name, the oldest first; none at all leaves the
 * field out.
 */
function companyWithAliases(company: { id: string; name: string }, aliases: readonly string[]): FennecCompany {
  const seen = new Set([company.name.trim().toLowerCase()]);
  const kept: string[] = [];
  for (const raw of aliases) {
    const alias = raw.replace(/\s+/g, " ").trim();
    const key = alias.toLowerCase();
    if (!alias || alias.length > MAX_NAME || seen.has(key)) continue;
    seen.add(key);
    kept.push(alias);
    if (kept.length === MAX_ALIASES) break;
  }
  return { id: company.id, name: company.name, ...(kept.length ? { aliases: kept } : {}) };
}

async function isClient(tx: DbOrTx, companyId: string, spacesFor: "first_opportunity" | "every_company" | "none"): Promise<boolean> {
  if (spacesFor === "none") return false;
  if (spacesFor === "every_company") return true;
  const [deal] = await tx.select({ id: deals.id }).from(deals).where(eq(deals.companyId, companyId)).limit(1);
  return !!deal;
}

/**
 * Call wherever a company is made or gains an opportunity; a second call for the same company queues
 * nothing.
 */
export async function announceIfClient(tx: DbOrTx, companyId: string): Promise<void> {
  const { clientDocumentsIn, clientSpacesFor } = await clientDocumentSettings(tx);
  if (clientDocumentsIn !== "library") return;
  if (!(await isClient(tx, companyId, clientSpacesFor))) return;
  const eventId = `company.created:${companyId}`;
  await enqueueJob(tx, COMPANY_EVENT_JOB, { eventId, type: "created", companyId } satisfies CompanyEventPayload, { idempotencyKey: `library:${eventId}` });
}

/**
 * Run when Library is first found connected (`settleDocumentsHome`) or `client_spaces_for` changes while
 * it is. One statement, not one round trip per company; the idempotency key keeps each announcement
 * single.
 */
export async function announceExistingClients(tx: DbOrTx): Promise<number> {
  const { clientDocumentsIn, clientSpacesFor } = await clientDocumentSettings(tx);
  if (clientDocumentsIn !== "library" || clientSpacesFor === "none") return 0;
  const withDeal = clientSpacesFor === "first_opportunity" ? sql`AND EXISTS (SELECT 1 FROM deals d WHERE d.company_id = c.id)` : sql``;
  const rows = await tx.execute(sql`
    INSERT INTO job_outbox (id, kind, payload, idempotency_key)
    SELECT 'job_' || md5(random()::text || c.id),
           ${COMPANY_EVENT_JOB},
           jsonb_build_object('eventId', 'company.created:' || c.id, 'type', 'created', 'companyId', c.id),
           'library:company.created:' || c.id
    FROM companies c
    WHERE TRUE ${withDeal}
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id
  `);
  return (rows as unknown as unknown[]).length;
}

export async function announceRename(tx: DbOrTx, companyId: string): Promise<void> {
  const { clientDocumentsIn } = await clientDocumentSettings(tx);
  if (clientDocumentsIn !== "library") return;
  await enqueueJob(tx, COMPANY_EVENT_JOB, { eventId: newId("lev"), type: "renamed", companyId } satisfies CompanyEventPayload);
}

/**
 * Call before the merged rows are deleted: their names are taken now. The keeper may have just become a
 * client, since it gained their opportunities.
 */
export async function announceMerge(tx: DbOrTx, merged: ReadonlyArray<{ id: string; name: string }>, intoId: string): Promise<void> {
  const { clientDocumentsIn } = await clientDocumentSettings(tx);
  if (clientDocumentsIn !== "library") return;
  for (const company of merged) {
    await enqueueJob(tx, COMPANY_EVENT_JOB, { eventId: newId("lev"), type: "merged", companyId: company.id, companyName: company.name, intoId } satisfies CompanyEventPayload);
  }
  await announceIfClient(tx, intoId);
}

const DOCUMENTS_HOME_KEY = "client_documents_in";

/**
 * Where client documents live follows the connection, so nothing tells Fennec it changed. Run once per
 * worker start, this compares it with the `client_documents_in` row. Newly in Library, every client
 * company is announced and the row written; disconnected, the row goes back, and connecting again
 * announces afresh. Returns how many companies were announced.
 */
export async function settleDocumentsHome(db: DbOrTx): Promise<number> {
  const home = clientDocumentsHome();
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, DOCUMENTS_HOME_KEY)).for("update").limit(1);
    if ((row?.value ?? "fennec") === home) return 0;
    const announced = home === "library" ? await announceExistingClients(tx) : 0;
    await tx
      .insert(appSettings)
      .values({ key: DOCUMENTS_HOME_KEY, value: home })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: home, updatedAt: new Date(), updatedBy: null } });
    return announced;
  });
}

/**
 * Built from the company as it is now (a late created carries today's name). A company gone since is
 * dropped, as is everything once documents are back in Fennec. Throws to be retried.
 */
export async function deliverCompanyEvent(raw: Record<string, unknown>, dbx: DbOrTx): Promise<string> {
  const payload = raw as CompanyEventPayload;
  const { clientDocumentsIn } = await clientDocumentSettings(dbx);
  if (clientDocumentsIn !== "library") {
    // Never sent, so its key is let go: connecting Library again announces this company afresh.
    if (payload.type === "created") {
      await dbx.update(jobOutbox).set({ idempotencyKey: null }).where(eq(jobOutbox.idempotencyKey, `library:${payload.eventId}`));
    }
    return "skipped: Vulpes Library is not connected now";
  }
  const orgId = libraryOrgId();
  if (!orgId) throw new Error("This Fennec has no sign-in domain, so it has no organisation to name to Vulpes");
  const current = async (id: string) => (await dbx.select({ id: companies.id, name: companies.name }).from(companies).where(eq(companies.id, id)).limit(1))[0];
  let event: FennecCompanyEvent;
  if (payload.type === "merged") {
    const into = await current(payload.intoId);
    if (!into) return "skipped: the company it was merged into is gone";
    event = buildFennecCompanyMerged({ orgId, id: payload.eventId, company: { id: payload.companyId, name: payload.companyName }, into });
  } else {
    const company = await current(payload.companyId);
    if (!company) return "skipped: the company is gone";
    const aliases = await dbx.select({ alias: companyAliases.alias }).from(companyAliases).where(eq(companyAliases.companyId, company.id)).orderBy(asc(companyAliases.createdAt), asc(companyAliases.id));
    event = buildFennecCompanyEvent({
      type: payload.type === "created" ? "fennec.company.created" : "fennec.company.renamed",
      orgId,
      id: payload.eventId,
      company: companyWithAliases(company, aliases.map((a) => a.alias)),
    });
  }
  const answer = await sendCompanyEvent(event);
  return answer.outcome;
}
