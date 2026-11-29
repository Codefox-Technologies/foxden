import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describeCredentials } from "@codefox/shared/files/credentials.ts";
import { MAX_DOCUMENT_BYTES, prepareContent } from "@/modules/client-record/content";
import { allRows, ndaSignedOn, recordDocs, type FennecTools, type RecordDocs } from "./fennec";
import { sourceKey } from "./plan";
import { fileNameVerdict } from "./rules";
import { PLAN_FORMAT, type Plan, type PlanFile, type PlanGroup } from "./types";

/**
 * `apply`: carry out a plan a person has read. Idempotent: a
 * file whose bytes the company already holds is left alone, a file imported
 * before whose bytes changed becomes the next version of the same document
 * (found by its `source`), and a decision or a milestone already recorded is
 * not recorded twice. So a re-run after an interruption, or after the
 * folders gained a few files, adds exactly what is new.
 *
 * The plan is trusted for what a person decides (company, kind, audience,
 * confidential, which files) and not for what the files hold: each file is
 * read again here, and one that changed since the plan is checked again.
 * Two refusals no plan can lift: a credential file by its name, and a
 * folder, which is never imported whole.
 */

interface DocOutcome {
  path: string;
  title: string;
  documentId?: string;
  version?: number;
  kind?: string;
  confidential?: boolean;
  audience?: string;
  why?: string;
}

export interface CompanyOutcome {
  companyId: string;
  companyName: string;
  added: DocOutcome[];
  versions: DocOutcome[];
  already: DocOutcome[];
  refused: DocOutcome[];
  failed: DocOutcome[];
  decisions: { recorded: number; already: number; skipped: string[]; failed: string[] };
  milestones: string[];
}

export interface ApplyResult {
  companies: CompanyOutcome[];
  /** Groups left out because nobody chose their company. */
  unmatchedFiles: number;
  failures: number;
}

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const sameWords = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Refuses a plan that is not one, before anything is written. */
export function assertPlan(json: unknown): Plan {
  const plan = json as Plan;
  if (!plan || plan.format !== PLAN_FORMAT || !Array.isArray(plan.groups)) {
    throw new Error(`This is not an import plan (format ${PLAN_FORMAT}): make one with \`plan <folder>...\`.`);
  }
  return plan;
}

export async function applyPlan(plan: Plan, tools: FennecTools, opts: { progress?: (line: string) => void } = {}): Promise<ApplyResult> {
  const progress = opts.progress ?? (() => {});
  const outcomes = new Map<string, CompanyOutcome>();
  const docsCache = new Map<string, RecordDocs>();
  let unmatchedFiles = 0;

  const outcomeFor = (companyId: string, name: string): CompanyOutcome => {
    let o = outcomes.get(companyId);
    if (!o) {
      o = { companyId, companyName: name, added: [], versions: [], already: [], refused: [], failed: [], decisions: { recorded: 0, already: 0, skipped: [], failed: [] }, milestones: [] };
      outcomes.set(companyId, o);
    }
    return o;
  };
  const docsFor = async (companyId: string) => {
    if (!docsCache.has(companyId)) docsCache.set(companyId, await recordDocs(tools, companyId));
    return docsCache.get(companyId)!;
  };

  for (const group of plan.groups) {
    // A version follows the file its chain starts from, in its place in the chain.
    const ordered = [
      ...group.files.filter((f) => !f.versionOf),
      ...group.files.filter((f) => f.versionOf).sort((a, b) => (a.versionRank ?? 0) - (b.versionRank ?? 0)),
    ];
    for (const file of ordered) {
      if (file.action !== "import") continue;
      const companyId = file.companyId === undefined ? group.companyId : file.companyId;
      if (!companyId) {
        unmatchedFiles++;
        continue;
      }
      const outcome = outcomeFor(companyId, companyId === group.companyId ? (group.companyName ?? companyId) : companyId);
      await importFile(group, file, companyId, outcome, await docsFor(companyId), tools).catch((err: Error) => {
        outcome.failed.push({ path: file.path, title: file.title ?? file.path, why: err.message });
      });
      progress(`${outcome.companyName}: ${file.path}`);
    }
  }

  for (const group of plan.groups) {
    if (!group.companyId) continue;
    const outcome = outcomeFor(group.companyId, group.companyName ?? group.companyId);
    await recordDecisions(group, outcome, tools);
    for (const proposal of group.proposals) {
      if (proposal.accept !== true) continue;
      if (!proposal.dealId) {
        outcome.milestones.push(`not marked: the NDA in ${proposal.file} names no deal (set dealId)`);
        continue;
      }
      try {
        const already = await ndaSignedOn(tools, proposal.dealId);
        if (already) {
          outcome.milestones.push(`NDA already marked signed on ${proposal.dealId} (${already})`);
          continue;
        }
        await tools.call("mark_opportunity_milestone", { dealId: proposal.dealId, step: "nda_signed", happenedAt: proposal.happenedAt });
        outcome.milestones.push(`marked ${proposal.dealId}'s NDA signed on ${proposal.happenedAt}, from ${proposal.file}`);
      } catch (err) {
        outcome.milestones.push(`could not mark ${proposal.dealId}'s NDA signed: ${(err as Error).message}`);
      }
    }
  }

  const companies = [...outcomes.values()];
  return { companies, unmatchedFiles, failures: companies.reduce((n, c) => n + c.failed.length + c.decisions.failed.length, 0) };
}

async function importFile(group: PlanGroup, file: PlanFile, companyId: string, outcome: CompanyOutcome, docs: RecordDocs, tools: FennecTools): Promise<void> {
  const title = file.title?.trim() || path.posix.basename(file.path);
  const said: DocOutcome = { path: file.path, title };
  if (file.path.endsWith("/")) {
    outcome.refused.push({ ...said, why: "a folder is never imported whole: point the importer at it to have its files decided one by one" });
    return;
  }
  const name = path.posix.basename(file.path);
  if (fileNameVerdict(name)?.rule === "credential-name") {
    outcome.refused.push({ ...said, why: "a credential file by its name: never imported, whatever the plan says" });
    return;
  }
  const abs = path.join(group.root, group.folder, file.path);
  const bytes = await readFile(abs).catch(() => null);
  if (!bytes) throw new Error(`the file is no longer at ${abs}`);
  if (bytes.length > MAX_DOCUMENT_BYTES) {
    outcome.refused.push({ ...said, why: `now over the ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB a version holds` });
    return;
  }
  const text = file.textFrom ? await readFile(path.join(group.root, group.folder, file.textFrom), "utf8").catch(() => undefined) : undefined;
  const digest = sha(bytes);

  // Changed since the plan was read: what a person approved was other bytes, so the safety check runs again.
  // A person who set a credential refusal to import knew what it held; nobody approved a credential that arrived later.
  if (file.sha256 && digest !== file.sha256 && file.rule !== "credential-content") {
    const prepared = await prepareContent({ bytes, fileName: name, ...(text ? { text } : {}) });
    if (prepared.findings.length > 0) {
      outcome.refused.push({ ...said, why: `changed since the plan, and now holds something shaped like a credential: ${describeCredentials(prepared.findings)}` });
      return;
    }
  }

  const onRecord = docs.bySha.get(digest);
  if (onRecord) {
    outcome.already.push({ ...said, documentId: onRecord.id, why: `already on the record as “${onRecord.title}”${onRecord.version > 1 ? `, version ${onRecord.version}` : ""}` });
    return;
  }
  const source = sourceKey(group.root, path.posix.join(group.folder, file.path));
  const content = { fileBase64: bytes.toString("base64"), fileName: name, ...(text ? { text } : {}) };

  // A variant is a version of the document its chain's first file made (or already had, on a re-run).
  let earlier: { id: string; title: string } | undefined = docs.bySource.get(source);
  let note = "Imported again: the file changed since the last import.";
  if (file.versionOf) {
    const head = group.files.find((f) => f.path === file.versionOf);
    if (!head) throw new Error(`its first version, ${file.versionOf}, is not in the plan`);
    const headSource = sourceKey(group.root, path.posix.join(group.folder, head.path));
    earlier = docs.bySource.get(headSource) ?? (head.existingDocumentId ? { id: head.existingDocumentId, title: head.title ?? head.path } : undefined);
    if (!earlier) {
      outcome.refused.push({ ...said, why: `its first version (${head.path}) is not imported: delete versionOf to import it as a document of its own` });
      return;
    }
    note = `Imported from ${source}: a later version of ${head.path}.`;
  }
  if (earlier) {
    const result = (await tools.call("add_document_version", { documentId: earlier.id, ...content, note })) as { versionId: string; version: number; unchanged?: true };
    docs.bySha.set(digest, { id: earlier.id, title: earlier.title, version: result.version });
    // Fennec answers a re-save of its latest content with `unchanged` and writes nothing.
    if (result.unchanged) outcome.already.push({ ...said, documentId: earlier.id, why: `already on the record as “${earlier.title}”, version ${result.version}` });
    else outcome.versions.push({ ...said, title: earlier.title, documentId: earlier.id, version: result.version });
    return;
  }

  // The group's deal belongs to the group's company: a file moved to another company leaves it behind.
  const dealId = file.dealId !== undefined ? file.dealId : companyId === group.companyId ? group.dealId : null;
  const result = (await tools.call("add_document", {
    companyId,
    ...(dealId ? { dealId } : {}),
    title,
    // A kind nobody changed is left for Fennec to guess, so the record knows it was a guess and one click settles it.
    ...(file.kind && file.kind !== file.guessedKind ? { kind: file.kind } : {}),
    audience: file.audience ?? "internal",
    confidential: !!file.confidential,
    ...(file.status ? { status: file.status } : {}),
    ...content,
    source,
    note: file.confidentialReason ? `Imported. Marked confidential: ${file.confidentialReason}.` : "Imported.",
  })) as { id: string; version?: number; kind: string; confidential: boolean; audience: string; unchanged?: true };
  docs.bySha.set(digest, { id: result.id, title, version: result.version ?? 1 });
  // The same content already on this company and deal (a listing this key could not see, or a run alongside): nothing was written.
  if (result.unchanged) {
    outcome.already.push({ ...said, documentId: result.id, why: "already on the record: Fennec found the same content and wrote nothing" });
    return;
  }
  docs.bySource.set(source, { id: result.id, title, version: 1, sha256: digest });
  outcome.added.push({ ...said, documentId: result.id, kind: result.kind, confidential: result.confidential, audience: result.audience });
}

async function recordDecisions(group: PlanGroup, outcome: CompanyOutcome, tools: FennecTools): Promise<void> {
  const wanted = group.decisions.filter((d) => d.record);
  outcome.decisions.skipped.push(...group.decisions.filter((d) => !d.record).map((d) => `${d.from} #${d.index + 1}: ${d.note ?? "not to be recorded"}`));
  if (wanted.length === 0) return;
  const existing = (await allRows(tools, "list_decisions", { companyId: group.companyId, includeSuperseded: true }, 200).catch(() => [])) as Array<Record<string, unknown>>;
  // A row written earlier may say "house" for the global scope.
  const held = new Set(existing.map((r) => `${r.scope === "house" ? "global" : r.scope}\u0000${r.dealId ?? ""}\u0000${sameWords(String(r.decision ?? ""))}`));
  for (const d of wanted) {
    if (!d.decidedBy) continue;
    // A deal decision on a company with no single deal is the company's, here and when a re-run compares.
    const scope = d.scope === "deal" && !group.dealId ? "company" : d.scope;
    const onDeal = scope === "deal" ? group.dealId : null;
    const key = `${scope}\u0000${onDeal ?? ""}\u0000${sameWords(d.decision)}`;
    if (held.has(key)) {
      outcome.decisions.already++;
      continue;
    }
    try {
      await tools.call("record_decision", {
        topics: d.topics,
        decision: d.decision,
        decidedBy: d.decidedBy,
        ...(onDeal ? { dealId: onDeal } : { companyId: group.companyId }),
        scope,
        ...(d.reason ? { reason: d.reason } : {}),
        ...(d.decidedAt ? { decidedAt: d.decidedAt } : {}),
        source: d.source,
      });
      held.add(key);
      outcome.decisions.recorded++;
    } catch (err) {
      outcome.decisions.failed.push(`${d.from} #${d.index + 1}: ${(err as Error).message}`);
    }
  }
}
