import { asc, eq, sql } from "drizzle-orm";
import { buildFennecCompanyEvent, buildFennecCompanyMerged, type FennecCompany, type FennecCompanyEvent } from "@codefox/shared/contracts/library-fennec.ts";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { companies, companyAliases, deals, jobOutbox } from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { clientDocumentSettings } from "@/modules/settings/registry";
import { libraryOrgId } from "./pair";
import { sendCompanyEvent } from "./send";

/**
 * Fennec's companies, told to Library (phase 2), so each client has its one client space there.
 *
 * Nothing is sent while `client_documents_in` is fennec: Fennec then keeps its
 * own documents exactly as shipped. At library:
 *
 * - **created** says a company is now a client: as soon as it exists with
 *   `client_spaces_for` at every_company, once it has an opportunity at
 *   first_opportunity (the default: the acquisition worker and lead capture
 *   make many companies that are not clients), never at none. Each company is
 *   announced once (its job's idempotency key), from the one place a company
 *   is made (`findOrCreateCompany`), the one place an opportunity is made, an
 *   opportunity moved onto a company, the keeper of a merge, and the switch
 *   itself (`announceExistingClients`).
 * - **renamed** and **merged** are sent whatever `client_spaces_for` says, as a
 *   space may have been made by hand; Library ignores a company it has no
 *   space for. Fennec has no way to delete a company (a merge is the only
 *   removal), so it never sends `fennec.company.deleted`.
 *
 * Each is a job queued in the transaction of the company write, so a company
 * is made whether or not Library is up; the worker sends it (`deliverCompanyEvent`)
 * and the outbox retries it with backoff. The event id is fixed when it is
 * queued, so a retry is the same event and Library absorbs it.
 *
 * A created or renamed event carries the company's aliases (`company_aliases`),
 * so Library finds a space a person made by hand under any name the company goes
 * by before it makes one.
 */

const COMPANY_EVENT_JOB = "library.company_event" as const;

type CompanyEventPayload =
  | { eventId: string; type: "created" | "renamed"; companyId: string }
  | { eventId: string; type: "merged"; companyId: string; companyName: string; intoId: string };

/** The most aliases one event carries, and the longest (the contract's bounds, `library-fennec.ts`). */
const MAX_ALIASES = 50;
const MAX_NAME = 300;

/**
 * A company as the contract carries it: its aliases trimmed, each once (case aside), never its own name, the
 * oldest first and at most 50; none at all leaves the field out, as a sender that knows of none does.
 */
export function companyWithAliases(company: { id: string; name: string }, aliases: readonly string[]): FennecCompany {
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

/** Whether this company is a client by the workspace's rule, now. */
async function isClient(tx: DbOrTx, companyId: string, spacesFor: "first_opportunity" | "every_company" | "none"): Promise<boolean> {
  if (spacesFor === "none") return false;
  if (spacesFor === "every_company") return true;
  const [deal] = await tx.select({ id: deals.id }).from(deals).where(eq(deals.companyId, companyId)).limit(1);
  return !!deal;
}

/**
 * Announce a company as a client when the workspace's rule says it is one.
 * Called wherever a company is made or gains an opportunity; a second call for
 * the same company queues nothing.
 */
export async function announceIfClient(tx: DbOrTx, companyId: string): Promise<void> {
  const { clientDocumentsIn, clientSpacesFor } = await clientDocumentSettings(tx);
  if (clientDocumentsIn !== "library") return;
  if (!(await isClient(tx, companyId, clientSpacesFor))) return;
  const eventId = `company.created:${companyId}`;
  await enqueueJob(tx, COMPANY_EVENT_JOB, { eventId, type: "created", companyId } satisfies CompanyEventPayload, { idempotencyKey: `library:${eventId}` });
}

/**
 * Every existing company the rule now makes a client, announced: run when
 * `client_documents_in` turns to library or `client_spaces_for` changes while
 * it is. One statement, so switching an instance with thousands of companies
 * does not insert them one round trip at a time; the idempotency key keeps
 * each company's announcement single.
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

/** A company's name changed: its client space's label follows. */
export async function announceRename(tx: DbOrTx, companyId: string): Promise<void> {
  const { clientDocumentsIn } = await clientDocumentSettings(tx);
  if (clientDocumentsIn !== "library") return;
  await enqueueJob(tx, COMPANY_EVENT_JOB, { eventId: newId("lev"), type: "renamed", companyId } satisfies CompanyEventPayload);
}

/**
 * Companies folded into `into`: each one's space is unlinked in Library, with a
 * note. Their names are taken now, since their rows are about to go. The
 * keeper may have just become a client (it gained their opportunities).
 */
export async function announceMerge(tx: DbOrTx, merged: ReadonlyArray<{ id: string; name: string }>, intoId: string): Promise<void> {
  const { clientDocumentsIn } = await clientDocumentSettings(tx);
  if (clientDocumentsIn !== "library") return;
  for (const company of merged) {
    await enqueueJob(tx, COMPANY_EVENT_JOB, { eventId: newId("lev"), type: "merged", companyId: company.id, companyName: company.name, intoId } satisfies CompanyEventPayload);
  }
  await announceIfClient(tx, intoId);
}

/**
 * The worker's half: build the event from the company as it is NOW (a late
 * created carries today's name) and send it. A company gone since is dropped,
 * as is everything once documents are back in Fennec. Throws to be retried.
 */
export async function deliverCompanyEvent(raw: Record<string, unknown>, dbx: DbOrTx): Promise<string> {
  const payload = raw as CompanyEventPayload;
  const { clientDocumentsIn } = await clientDocumentSettings(dbx);
  if (clientDocumentsIn !== "library") {
    // Never sent, so its key is let go: switching back to library announces this company afresh.
    if (payload.type === "created") {
      await dbx.update(jobOutbox).set({ idempotencyKey: null }).where(eq(jobOutbox.idempotencyKey, `library:${payload.eventId}`));
    }
    return "skipped: client documents are kept in Fennec now";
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
