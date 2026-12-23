import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import type { SpaceRight } from "@codefox/shared/access";
import { getDb } from "@/lib/db/client";
import { jobOutbox, pages, proposalChanges, spaces, type CollaborationFrom, type ReviewAsks } from "@/lib/db/schema";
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

export async function collaboration(spaceId: string, set: { suggestionsFrom?: CollaborationFrom; commentsFrom?: CollaborationFrom; reviewAsks?: ReviewAsks }) {
  await getDb().update(spaces).set(set).where(eq(spaces.id, spaceId));
}

const made = new Set<string>();

/** Another test file counts the notice lane's backlog. */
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

export async function suggest(s: Setting, by: Person, markdown: string) {
  const started = await startSuggesting({ actor: by, organisationId: s.org.id, pageId: s.pageId });
  if (!started.ok) return started;
  return saveDraft({ actor: by, organisationId: s.org.id, pageId: s.pageId, proposalId: started.proposalId, baseVersion: started.baseVersion, markdown });
}

export async function changeRows(proposalId: string) {
  return getDb().select().from(proposalChanges).where(eq(proposalChanges.proposalId, proposalId)).orderBy(proposalChanges.baseFrom, proposalChanges.number);
}

export async function decide(s: Setting, by: Person, proposalId: string, picks: Array<[number, Decision["decision"], Omit<Decision, "number" | "hash" | "decision">?]>) {
  const rows = await changeRows(proposalId);
  const decisions = picks.map(([at, decision, extra]) => ({ number: rows[at - 1]!.number, hash: rows[at - 1]!.hash, decision, ...extra }));
  return decideChanges({ actor: by, organisationId: s.org.id, proposalId, decisions });
}
