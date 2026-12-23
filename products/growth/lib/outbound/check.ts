import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { homeChecks, outreachDomains, outreachMailboxes, outreachTokens } from "@/lib/db/schema";
import type { DefinitionProblem, SequenceDefinition } from "./definition";
import { capeLinked, culpeoLinked } from "./links";
import { definitionProblems } from "./problems";
import { CHECK_WORDS } from "./words";
import { openOutreachSecret } from "./mail/box";
import { practiceOutreachAllowed } from "./mail/practice";
import { grantAvailable } from "./mail/tokens";

/** The same prerequisites for setup, starting and resuming. No network request or token refresh. */
export async function mailboxChecks(db: DbOrTx, ids?: string[]) {
  const rows = await db.select({
    id: outreachMailboxes.id, address: outreachMailboxes.address, state: outreachMailboxes.state,
    provider: outreachMailboxes.provider, secret: outreachMailboxes.secretBox,
    grant: outreachTokens.sealed, domain: outreachDomains.status, removed: outreachDomains.removedAt,
  }).from(outreachMailboxes)
    .innerJoin(outreachDomains, eq(outreachDomains.id, outreachMailboxes.domainId))
    .leftJoin(outreachTokens, and(eq(outreachTokens.mailboxId, outreachMailboxes.id),
      eq(outreachTokens.provider, outreachMailboxes.provider), isNull(outreachTokens.revokedAt)))
    .where(and(isNull(outreachMailboxes.removedAt), ids ? inArray(outreachMailboxes.id, ids) : undefined));
  return rows.map(({ id, address, state, provider, secret, grant, domain, removed }) => {
    const problem = state !== "active" ? CHECK_WORDS.mailboxNotActive(address)
      : removed || domain !== "passing" ? CHECK_WORDS.domainFailing(address)
      : (provider === "practice" ? practiceOutreachAllowed() : provider === "smtp" ? secret && openOutreachSecret(id, secret) : grantAvailable(provider, id, grant))
        ? null : "Reconnect the mailbox in Settings, Outreach before starting the sequence.";
    return { id, provider, problem };
  });
}

/** `blocking` empty means it may start. */
export interface SequenceCheck {
  blocking: DefinitionProblem[];
  advice: DefinitionProblem[];
}

export async function checkSequence(dbx: DbOrTx, def: SequenceDefinition, links: { cape?: boolean; culpeo?: boolean } = {}): Promise<SequenceCheck> {
  const problems = definitionProblems(def);
  const block = (sentence: string, stepId: string | null = null) => problems.push({ stepId, block: true, sentence });
  if (def.mailbox_ids.length === 0) block(CHECK_WORDS.noMailbox);
  else {
    const boxes = new Map((await mailboxChecks(dbx, def.mailbox_ids)).map((row) => [row.id, row]));
    for (const id of def.mailbox_ids) {
      const row = boxes.get(id);
      if (!row) block(CHECK_WORDS.mailboxGone);
      else if (row.problem) block(row.problem);
    }
  }
  const call = def.steps.find((s) => s.kind === "call");
  if (call && !(links.cape ?? capeLinked())) block(CHECK_WORDS.callsNeedCape, call.id);
  const whatsapp = def.steps.find((s) => s.kind === "whatsapp");
  if (whatsapp && !(links.culpeo ?? culpeoLinked())) block(CHECK_WORDS.whatsappNeedsCulpeo, whatsapp.id);
  else if (whatsapp) {
    const [check] = await dbx.select({ result: homeChecks.result }).from(homeChecks).where(eq(homeChecks.id, "culpeo:company"));
    if (check?.result === "no_template") block("Get a template approved in Culpeo, then check WhatsApp again on Home.", whatsapp.id);
    if (check?.result === "failed") block("Check the link to Culpeo and run the WhatsApp check again on Home.", whatsapp.id);
  }
  const unique = (list: DefinitionProblem[]) => list.filter((p, i) => list.findIndex((q) => q.sentence === p.sentence) === i);
  return { blocking: unique(problems.filter((p) => p.block)), advice: unique(problems.filter((p) => !p.block)) };
}
