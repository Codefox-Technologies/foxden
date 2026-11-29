/**
 * What proposals' integration tests build on: a team space with a manager (Cal), an editor (Eve), a reader
 * (Bea) and an agent identity, a doc page with a first version written through the write path, and the
 * calls a person or an AI makes, each with a fresh idempotency key.
 */
import { and, asc, eq, inArray, like, or, sql } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import type { SpaceRight } from "@codefox/shared/access";
import { getDb } from "@/lib/db/client";
import { jobOutbox, pages, proposalChanges, proposals, spaces, type CollaborationFrom, type ReviewAsks } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { CONSUMED_EVENTS } from "@/lib/outbox/jobs";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import type { Actor } from "@/lib/write/access";
import { latest, write } from "@/lib/write/test-fixtures";
import { decideChanges, type Decision } from "./accept";
import { proposeEdit, saveDraft, startSuggesting } from "./write";

export const doc = (...blocks: string[]) => `${blocks.join("\n\n")}\n`;
export const BASE = doc("# Q4 pricing plan", "Price: 10 per seat.", "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 30.");

export interface Person extends Actor {
  name: string;
  email: string;
  organisationId: string;
}

export interface Setting {
  org: Org;
  cal: Person;
  eve: Person;
  bea: Person;
  agent: Person;
  spaceId: string;
  pageId: string;
}

const person = (p: { id: string; name: string; email: string; organisationId: string }, kind: "person" | "agent" = "person"): Person => ({ id: p.id, name: p.name, email: p.email, organisationId: p.organisationId, kind });

/** The space's collaboration settings, as its managers would set them. */
export async function collaboration(spaceId: string, set: { suggestionsFrom?: CollaborationFrom; commentsFrom?: CollaborationFrom; reviewAsks?: ReviewAsks }) {
  await getDb().update(spaces).set(set).where(eq(spaces.id, spaceId));
}

/** The organisations this test file made, so it can settle the notices it left waiting. */
const made = new Set<string>();

/**
 * Marks done the notices this file's writes queued and never ran (proposals' notices, and the write path's
 * events the notice lane consumes), when the file ends, as comments' tests do (lib/comments/test-jobs.ts):
 * another file that counts the notice lane's backlog (lib/outbox/notices.int.test.ts) starts from what it left.
 */
export async function clearNotices(): Promise<void> {
  if (made.size === 0) return;
  await getDb()
    .update(jobOutbox)
    .set({ status: "done" })
    .where(
      and(
        or(like(jobOutbox.kind, "library.deliver.notice.%"), inArray(jobOutbox.kind, [...CONSUMED_EVENTS])),
        inArray(jobOutbox.status, ["pending", "failed"]),
        inArray(sql<string>`${jobOutbox.payload} ->> 'organisationId'`, [...made]),
      ),
    );
}

export async function setting(opts: { markdown?: string; agentRight?: SpaceRight; visibility?: "org" | "private" } = {}): Promise<Setting> {
  const org = await seedOrg();
  made.add(org.id);
  const cal = person(await seedPerson(org, { name: "Cal Manager" }));
  const eve = person(await seedPerson(org, { name: "Eve Editor" }));
  const bea = person(await seedPerson(org, { name: "Bea Reader" }));
  const agent = person(await seedPerson(org, { kind: "agent", name: "Deck agent" }), "agent");
  const space = await seedSpace(org, {
    visibility: opts.visibility ?? "private",
    members: [
      [cal.id, "manage"],
      [eve.id, "edit"],
      [bea.id, "read"],
      [agent.id, opts.agentRight ?? "edit"],
    ],
  });
  const pageId = newId("pge");
  await getDb().insert(pages).values({ id: pageId, organisationId: org.id, spaceId: space.id, sortKey: "a0", kind: "doc", title: "Q4 pricing plan" });
  const first = await write({ organisationId: org.id, pageId, userId: cal.id }, opts.markdown ?? BASE);
  if (!first.ok) throw new Error(first.message);
  return { org, cal, eve, bea, agent, spaceId: space.id, pageId };
}

/** An AI's whole doc as a proposal on the page's current version. */
export async function propose(s: Setting, by: Person, markdown: string, over: { baseVersion?: number; idempotencyKey?: string; mcpSessionId?: string } = {}) {
  return proposeEdit({
    actor: by,
    organisationId: s.org.id,
    pageId: s.pageId,
    baseVersion: over.baseVersion ?? (await latest(s.pageId))!,
    markdown,
    idempotencyKey: over.idempotencyKey ?? randomId(),
    mcpSessionId: over.mcpSessionId ?? "mcs_test",
  });
}

/** A person's suggest mode: entered, then their draft saved reading `markdown`. */
export async function suggest(s: Setting, by: Person, markdown: string) {
  const started = await startSuggesting({ actor: by, organisationId: s.org.id, pageId: s.pageId });
  if (!started.ok) return started;
  return saveDraft({ actor: by, organisationId: s.org.id, pageId: s.pageId, proposalId: started.proposalId, baseVersion: started.baseVersion, markdown });
}

export async function changeRows(proposalId: string) {
  return getDb().select().from(proposalChanges).where(eq(proposalChanges.proposalId, proposalId)).orderBy(proposalChanges.baseFrom, proposalChanges.number);
}

export async function proposalRow(proposalId: string) {
  const [row] = await getDb().select().from(proposals).where(eq(proposals.id, proposalId));
  return row!;
}

/** A reviewer's decisions, by each change's place in the doc (1 = the first), with the hashes they were shown. */
export async function decide(s: Setting, by: Person, proposalId: string, picks: Array<[number, Decision["decision"], Omit<Decision, "number" | "hash" | "decision">?]>) {
  const rows = await changeRows(proposalId);
  const decisions = picks.map(([at, decision, extra]) => ({ number: rows[at - 1]!.number, hash: rows[at - 1]!.hash, decision, ...extra }));
  return decideChanges({ actor: by, organisationId: s.org.id, proposalId, decisions });
}

/** The proposal's notice jobs in the order they were made (tests compare them as a list: never the heap's order). */
export async function noticeJobs(proposalId: string) {
  return getDb()
    .select({ kind: jobOutbox.kind, payload: jobOutbox.payload, key: jobOutbox.idempotencyKey })
    .from(jobOutbox)
    .where(and(eq(jobOutbox.kind, "library.deliver.notice.proposal")))
    .orderBy(asc(jobOutbox.createdAt), asc(jobOutbox.id))
    .then((rows) => rows.filter((r) => (r.payload as { proposalId?: string }).proposalId === proposalId));
}
