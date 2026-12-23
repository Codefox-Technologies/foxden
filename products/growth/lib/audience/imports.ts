import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { csvLine } from "@codefox/shared/files/csv.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { contacts, importProblems, imports, topics, users, type ImportFile, type ImportKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { tell } from "@/lib/notifications/service";
import { madeByTool, type Via } from "@/lib/outward/hold";
import { deleteObject, getObject, putObject } from "@/lib/storage";
import { recordConsent, type ConsentChange } from "./consent";
import {
  guessField,
  IMPORT_LIMITS,
  isField,
  isMailchimp,
  mailchimpMapping,
  mailchimpPart,
  parseList,
  readRow,
  ROW_REASON_COPY,
  type Candidate,
  type Field,
  type ReadList,
  type RowReason,
} from "./lists";
import { liveSuppressions, suppressAddresses } from "./suppressions";
import { LIMITS } from "./words";
import { keepNoesOnNewContacts } from "@/lib/audience/erased-noes";
import { emitGrowthEvent } from "@/lib/outgoing-events/emit";

/**
 * A page of rows per transaction, with its contacts, consent events, suppressions, problems, counts and `next_row`
 * together, then the next page queued under a key named for where it starts. A worker that dies mid-page runs it
 * again from the same row, and a job whose start no longer matches `next_row` does nothing.
 * An import never subscribes again a contact who left a topic, and never takes an address off the do-not-mail list.
 */

export type ImportRow = typeof imports.$inferSelect;

export const CONSENT_REFUSAL = "Confirm that these people agreed to hear from you: an import is only for a list of people who did.";
export const STATEMENT_REFUSAL = "Say where this list came from, in a sentence: it is kept with every contact it brings in.";

const liveTopicList = (dbx: DbOrTx) => dbx.select({ id: topics.id, name: topics.name }).from(topics).where(isNull(topics.archivedAt)).orderBy(asc(topics.name));

export function describeLists(read: readonly ReadList[], live: ReadonlyArray<{ id: string; name: string }>) {
  const kind: ImportKind = read.every((f) => isMailchimp(f.headers)) ? "mailchimp" : "csv";
  const files: ImportFile[] = read.map((f) => ({
    key: null,
    name: f.name,
    bytes: Buffer.byteLength(f.text),
    rows: f.rows.length,
    headers: f.headers,
    ...(kind === "mailchimp" ? { part: mailchimpPart(f.name, f.headers) } : {}),
    preview: f.rows.slice(0, IMPORT_LIMITS.preview),
  }));
  const mapping: Record<string, Field> = {};
  for (const f of read) {
    const guess = kind === "mailchimp" ? mailchimpMapping(f.headers) : null;
    for (const h of f.headers) if (!(h in mapping)) mapping[h] = guess ? guess[h]! : guessField(h, live);
  }
  return { kind, files, mapping, total: files.reduce((n, f) => n + f.rows, 0) };
}

/**
 * The row comes first, naming every key, so a process that dies between the two leaves a draft the sweep removes,
 * never a file nobody can find. A store that refuses takes the draft back with it.
 */
export async function createImportDraft(db: Db, by: User, read: readonly ReadList[]): Promise<{ id: string }> {
  const described = describeLists(read, await liveTopicList(db));
  const id = newId("imp");
  described.files.forEach((f, i) => (f.key = `imports/${id}/${i}.csv`));
  await db.insert(imports).values({
    id,
    kind: described.kind,
    state: "draft",
    files: described.files,
    mapping: described.mapping,
    totalRows: described.total,
    createdBy: by.id,
  });
  try {
    for (let i = 0; i < read.length; i++) await putObject(described.files[i]!.key!, Buffer.from(read[i]!.text, "utf8"));
  } catch (err) {
    await db.delete(imports).where(eq(imports.id, id));
    await dropFiles(described.files);
    throw err;
  }
  return { id };
}

function checkMapping(files: readonly ImportFile[], mapping: Readonly<Record<string, string>>, topicIds: ReadonlySet<string>): Refused | null {
  for (const [heading, field] of Object.entries(mapping)) {
    if (!isField(field, topicIds)) return { error: `"${field}" is not something a column can fill (for ${heading}).` };
  }
  for (const f of files) {
    if (!f.headers.some((h) => mapping[h] === "email")) return { error: `Choose the column that holds the email address in ${f.name}.` };
  }
  return null;
}

/** The member's confirmation that these people agreed is recorded as theirs, with the time. */
export async function startImport(
  db: Db,
  by: User,
  id: string,
  input: { mapping?: Readonly<Record<string, string>>; topicId?: string | null; statement: string; consent: boolean; via: Via },
): Promise<Refused | { id: string; state: "queued"; rows: number }> {
  if (input.consent !== true) return { error: CONSENT_REFUSAL };
  const statement = input.statement.trim();
  if (!statement) return { error: STATEMENT_REFUSAL };
  if (statement.length > LIMITS.statement) return { error: `Keep it under ${LIMITS.statement} characters.` };
  return db.transaction(async (tx) => {
    const [imp] = await tx.select().from(imports).where(eq(imports.id, id)).for("update").limit(1);
    if (!imp) return { error: "No import has that id: list_imports names them." };
    if (imp.state !== "draft") return { error: "This import has started already: get_import, or its page, follows it." };
    const live = await liveTopicList(tx);
    const topicIds = new Set(live.map((t) => t.id));
    const topicId = input.topicId?.trim() || null;
    if (topicId && !topicIds.has(topicId)) return { error: "That topic is archived or does not exist: list_topics names the live ones." };
    const mapping = imp.kind === "csv" ? { ...imp.mapping, ...(input.mapping ?? {}) } : imp.mapping;
    const wrong = checkMapping(imp.files, mapping, topicIds);
    if (wrong) return wrong;
    await tx
      .update(imports)
      .set({
        state: "queued",
        mapping,
        topicId,
        sourceStatement: statement,
        confirmedBy: by.id,
        confirmedAt: new Date(),
        byTool: madeByTool(by, input.via),
        files: imp.files.map(({ preview: _preview, ...f }) => f),
      })
      .where(eq(imports.id, id));
    await enqueueJob(tx, "import.run", { importId: id, from: 0 }, { idempotencyKey: `import.run:${id}:0` });
    await writeAudit(tx, {
      actor: { type: "user", id: by.id },
      action: "import.started",
      targetType: "import",
      targetId: id,
      meta: { kind: imp.kind, rows: imp.totalRows, files: imp.files.length },
    });
    return { id, state: "queued" as const, rows: imp.totalRows };
  });
}

export async function discardImport(db: Db, by: User, id: string): Promise<Refused | { discarded: boolean }> {
  const gone = await db.transaction(async (tx): Promise<{ refused: string } | { files: ImportFile[] } | null> => {
    const [imp] = await tx.select().from(imports).where(eq(imports.id, id)).for("update").limit(1);
    if (!imp) return null;
    if (imp.state !== "draft") return { refused: "Only an import that has not started can be discarded." };
    await tx.delete(imports).where(eq(imports.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "import.discarded", targetType: "import", targetId: id });
    return { files: imp.files };
  });
  if (gone === null) return { discarded: false };
  if ("refused" in gone) return { error: gone.refused };
  await dropFiles(gone.files);
  return { discarded: true };
}

/** `preview` keeps nothing. */
export async function importLists(
  db: Db,
  by: User,
  read: readonly ReadList[],
  input: { mapping?: Readonly<Record<string, string>>; topicId?: string | null; statement: string; consent: boolean; preview?: boolean; via: Via },
) {
  if (input.preview) {
    const d = describeLists(read, await liveTopicList(db));
    const mapping = d.kind === "csv" ? { ...d.mapping, ...(input.mapping ?? {}) } : d.mapping;
    return { preview: true as const, kind: d.kind, rows: d.total, files: d.files, mapping };
  }
  if (input.consent !== true) return { error: CONSENT_REFUSAL };
  if (!input.statement.trim()) return { error: STATEMENT_REFUSAL };
  const { id } = await createImportDraft(db, by, read);
  const started = await startImport(db, by, id, input);
  if ("error" in started) {
    await discardImport(db, by, id);
    return started;
  }
  return started;
}

/** Kept between its pages so each page does not read and parse them again. */
let parsed: { id: string; lists: Array<{ headers: string[]; rows: string[][] }> } | null = null;

async function listsOf(imp: ImportRow): Promise<Array<{ headers: string[]; rows: string[][] }>> {
  if (parsed?.id === imp.id) return parsed.lists;
  const lists = [];
  for (const f of imp.files) {
    if (!f.key) throw new Error(`import ${imp.id}: ${f.name} is no longer stored`);
    lists.push(parseList((await getObject(f.key)).toString("utf8")));
  }
  parsed = { id: imp.id, lists };
  return lists;
}

interface PageRow {
  fileIndex: number;
  line: number;
  cells: string[];
}

function pageOf(lists: ReadonlyArray<{ rows: string[][] }>, from: number, n: number): PageRow[] {
  const out: PageRow[] = [];
  let start = 0;
  for (let f = 0; f < lists.length && out.length < n; f++) {
    const rows = lists[f]!.rows;
    for (let r = Math.max(0, from - start); r < rows.length && out.length < n; r++) out.push({ fileIndex: f, line: r + 2, cells: rows[r]! });
    start += rows.length;
  }
  return out;
}

type Outcome = "added" | "updated" | "unchanged" | "suppressed";

async function applyPage(tx: Tx, imp: ImportRow, lists: ReadonlyArray<{ headers: string[] }>, page: readonly PageRow[]) {
  const counts = { added: 0, updated: 0, unchanged: 0, suppressed: 0, skipped: 0, subscribed: 0 };
  const reasons: Record<string, number> = {};
  const problems: Array<{ row: PageRow; reason: RowReason; email: string | null }> = [];
  const firsts = new Map<string, Candidate>();
  for (const row of page) {
    const file = imp.files[row.fileIndex]!;
    const read = readRow(row.cells, {
      headers: lists[row.fileIndex]!.headers,
      mapping: imp.mapping,
      part: file.part,
      topicId: imp.topicId,
      evidence: { import_id: imp.id, file: file.name },
    });
    if (typeof read === "string") {
      counts.skipped++;
      reasons[read] = (reasons[read] ?? 0) + 1;
      const emailAt = lists[row.fileIndex]!.headers.findIndex((h) => imp.mapping[h] === "email");
      const email = emailAt >= 0 ? (row.cells[emailAt] ?? "").trim().toLowerCase() || null : null;
      problems.push({ row, reason: read, email });
      continue;
    }
    const first = firsts.get(read.normalizedEmail);
    if (!first) {
      firsts.set(read.normalizedEmail, read);
      continue;
    }
    // The same address again in this page: its values join the first's.
    counts.unchanged++;
    first.firstName = read.firstName ?? first.firstName;
    first.lastName = read.lastName ?? first.lastName;
    first.company = read.company ?? first.company;
    first.language = read.language ?? first.language;
    first.tags = [...new Set([...first.tags, ...read.tags])].sort();
    first.attributes = { ...first.attributes, ...read.attributes };
    first.topics.push(...read.topics);
    first.suppress = first.suppress ?? read.suppress;
  }

  const candidates = [...firsts.values()];
  const emails = candidates.map((c) => c.normalizedEmail);
  // Merge against the latest edit, locking in the same order as consent writes.
  const locked = (addresses: string[]) =>
    tx.select().from(contacts).where(inArray(contacts.normalizedEmail, addresses)).orderBy(asc(contacts.id)).for("no key update");
  const existing = new Map(
    emails.length ? (await locked(emails)).map((r) => [r.normalizedEmail, r]) : [],
  );
  const fresh = candidates.filter((c) => !existing.has(c.normalizedEmail));
  const added = new Set<string>();
  if (fresh.length) {
    const made = await tx
      .insert(contacts)
      .values(
        fresh.map((c) => ({
          id: newId("con"),
          email: c.email,
          normalizedEmail: c.normalizedEmail,
          firstName: c.firstName,
          lastName: c.lastName,
          company: c.company,
          language: c.language,
          tags: c.tags,
          attributes: c.attributes,
          source: "import" as const,
          sourceDetail: imp.id,
          changedByTool: imp.byTool,
          madeByTool: imp.byTool,
        })),
      )
      .onConflictDoNothing({ target: contacts.normalizedEmail })
      .returning();
    for (const r of made) {
      added.add(r.normalizedEmail);
      existing.set(r.normalizedEmail, r);
    }
    // An erased person's noes, kept at the address, come back with a contact made again for it.
    await keepNoesOnNewContacts(tx, made.map((r) => ({ id: r.id, email: r.normalizedEmail })));
    // Made meanwhile by someone else: updated below like any contact already here.
    const raced = fresh.filter((c) => !added.has(c.normalizedEmail)).map((c) => c.normalizedEmail);
    if (raced.length) for (const r of await locked(raced)) existing.set(r.normalizedEmail, r);
  }

  const touched = new Set<string>();
  for (const c of candidates) {
    if (added.has(c.normalizedEmail)) continue;
    const row = existing.get(c.normalizedEmail)!;
    const patch: Partial<typeof contacts.$inferInsert> = {};
    // A contact mirrored from Fennec keeps the name and company Fennec gives it.
    const owned = row.managedBy !== "fennec";
    if (owned && c.firstName && c.firstName !== row.firstName) patch.firstName = c.firstName;
    if (owned && c.lastName && c.lastName !== row.lastName) patch.lastName = c.lastName;
    if (owned && c.company && c.company !== row.company) patch.company = c.company;
    // Their language is Growth's own detail, a mirrored contact's too.
    if (c.language && c.language !== row.language) patch.language = c.language;
    const tags = [...new Set([...row.tags, ...c.tags])].sort();
    if (tags.length !== row.tags.length && tags.length <= LIMITS.tags) patch.tags = tags;
    const attributes = { ...row.attributes, ...c.attributes };
    if (JSON.stringify(attributes) !== JSON.stringify(row.attributes) && Object.keys(attributes).length <= LIMITS.attributes) patch.attributes = attributes;
    if (Object.keys(patch).length) {
      // A name an ad audience sends keeps a mark of its own (lib/paid/held.ts): a tool's import sets it, a person's clears
      // it.
      const details = patch.firstName !== undefined || patch.lastName !== undefined || patch.language !== undefined ? { detailsByToolAt: imp.byTool ? new Date() : null } : {};
      await tx.update(contacts).set({ ...patch, ...details, changedByTool: imp.byTool, updatedAt: new Date() }).where(eq(contacts.id, row.id));
      touched.add(c.normalizedEmail);
    }
  }

  await suppressAddresses(
    tx,
    candidates.filter((c) => c.suppress).map((c) => ({ normalizedEmail: c.normalizedEmail, reason: c.suppress!.reason, source: "import", note: c.suppress!.note })),
  );

  // An address on the do-not-mail list is brought in as a contact and stays there: the import's one topic for everyone
  // does not subscribe it.
  const suppressed = await liveSuppressions(tx, emails);
  const changes: ConsentChange[] = candidates.flatMap((c) =>
    c.topics.filter((t) => t.kind === "unsubscribed" || t.explicit || !suppressed.has(c.normalizedEmail)).map((t) => ({
      contactId: existing.get(c.normalizedEmail)!.id,
      topicId: t.topicId,
      kind: t.kind,
      basis: t.basis,
      source: "import" as const,
      evidence: t.evidence,
      actorId: imp.confirmedBy,
      // An import never subscribes again someone who left, nor turns an unsubscribe into a wait; it may record a leaving.
      onlyIfNew: t.kind !== "unsubscribed",
      byTool: imp.byTool,
    })),
  );
  const recorded = await recordConsent(tx, changes);
  const byId = new Map([...existing.values()].map((r) => [r.id, r.normalizedEmail]));
  const subscribedNow = new Set<string>();
  for (const r of recorded) {
    touched.add(byId.get(r.contactId)!);
    if (r.kind === "subscribed" || r.kind === "confirmed") subscribedNow.add(r.contactId);
  }
  counts.subscribed = subscribedNow.size;

  for (const c of candidates) {
    const outcome: Outcome = suppressed.has(c.normalizedEmail)
      ? "suppressed"
      : added.has(c.normalizedEmail)
        ? "added"
        : touched.has(c.normalizedEmail)
          ? "updated"
          : "unchanged";
    counts[outcome]++;
  }
  return { counts, reasons, problems };
}

/**
 * Does nothing when the import is not running from that row (a job left behind by a worker that died after its page
 * committed). The next page is queued in the same transaction.
 */
export async function runImportPage(importId: string, from: number, db: Db = getDb()): Promise<void> {
  let finished: ImportRow | null = null;
  await db.transaction(async (tx) => {
    const [imp] = await tx.select().from(imports).where(eq(imports.id, importId)).for("update").limit(1);
    if (!imp || (imp.state !== "queued" && imp.state !== "running") || imp.nextRow !== from) return;
    const lists = await listsOf(imp);
    const total = lists.reduce((n, l) => n + l.rows.length, 0);
    const page = pageOf(lists, from, IMPORT_LIMITS.page);
    const { counts, reasons, problems } = await applyPage(tx, imp, lists, page);

    const [{ kept } = { kept: 0 }] = await tx
      .select({ kept: sql<number>`count(*)::int` })
      .from(importProblems)
      .where(eq(importProblems.importId, imp.id));
    const room = Math.max(0, IMPORT_LIMITS.problems - kept);
    if (room > 0 && problems.length > 0) {
      await tx
        .insert(importProblems)
        .values(
          problems.slice(0, room).map((p) => ({
            importId: imp.id,
            fileIndex: p.row.fileIndex,
            line: p.row.line,
            reason: p.reason,
            normalizedEmail: p.email,
            cells: p.row.cells,
          })),
        )
        .onConflictDoNothing();
    }

    const next = from + page.length;
    const done = next >= total || page.length === 0;
    const merged = { ...imp.skippedReasons };
    for (const [k, v] of Object.entries(reasons)) merged[k] = (merged[k] ?? 0) + v;
    await tx
      .update(imports)
      .set({
        state: done ? "done" : "running",
        startedAt: imp.startedAt ?? new Date(),
        finishedAt: done ? new Date() : null,
        nextRow: next,
        totalRows: total,
        added: sql`${imports.added} + ${counts.added}`,
        updated: sql`${imports.updated} + ${counts.updated}`,
        unchanged: sql`${imports.unchanged} + ${counts.unchanged}`,
        suppressed: sql`${imports.suppressed} + ${counts.suppressed}`,
        skipped: sql`${imports.skipped} + ${counts.skipped}`,
        subscribed: sql`${imports.subscribed} + ${counts.subscribed}`,
        skippedReasons: merged,
      })
      .where(eq(imports.id, imp.id));
    if (done) {
      await tellStarter(tx, imp, "import.finished");
      await writeAudit(tx, { actor: { type: "system" }, action: "import.finished", targetType: "import", targetId: imp.id, meta: { rows: total } });
      // One post for the whole import, never one a row.
      await emitGrowthEvent(tx, "growth.import.finished", {
        ref: `imp:${imp.id}`,
        subject: { import_id: imp.id },
        data: { kind: imp.kind, added: imp.added + counts.added, updated: imp.updated + counts.updated, skipped: imp.skipped + counts.skipped },
        by: imp.createdBy ?? null,
      });
      finished = imp;
    } else {
      await enqueueJob(tx, "import.run", { importId: imp.id, from: next }, { idempotencyKey: `import.run:${imp.id}:${next}` });
    }
  });
  if (finished) {
    await forgetFiles(db, finished as ImportRow);
    if (parsed?.id === importId) parsed = null;
  }
}

export async function failImport(importId: string, db: Db = getDb()): Promise<void> {
  const failed = await db.transaction(async (tx) => {
    const [imp] = await tx.select().from(imports).where(eq(imports.id, importId)).for("update").limit(1);
    if (!imp || (imp.state !== "queued" && imp.state !== "running")) return null;
    await tx
      .update(imports)
      .set({ state: "failed", finishedAt: new Date(), error: "The import stopped on a fault before the end. The contacts it had brought in stay; the rest were not read." })
      .where(eq(imports.id, imp.id));
    await tellStarter(tx, imp, "import.failed");
    await writeAudit(tx, { actor: { type: "system" }, action: "import.failed", targetType: "import", targetId: imp.id, meta: { rows: imp.nextRow } });
    return imp;
  });
  if (failed) await forgetFiles(db, failed);
  if (parsed?.id === importId) parsed = null;
}

async function tellStarter(tx: Tx, imp: ImportRow, event: "import.finished" | "import.failed"): Promise<void> {
  const to = imp.confirmedBy ?? imp.createdBy;
  if (!to) return;
  await tell(tx, [to], event, { id: imp.id, name: importName(imp), href: `/contacts/imports/${imp.id}` });
}

/** Out of the store first, then their keys off its row, so nothing names them again. */
async function forgetFiles(db: Db, imp: Pick<ImportRow, "id" | "files">): Promise<void> {
  await dropFiles(imp.files);
  await db.update(imports).set({ files: imp.files.map((f) => ({ ...f, key: null })) }).where(eq(imports.id, imp.id));
}

export const DRAFT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const IMPORT_SWEEP_MS = 60 * 60 * 1000;

/** An import that is over but still names a file, because the worker died before dropping it, has it dropped now. */
export async function sweepImports(db: Db, now: Date = new Date()): Promise<{ drafts: number; files: number }> {
  const stale = await db
    .select({ id: imports.id })
    .from(imports)
    .where(and(eq(imports.state, "draft"), sql`${imports.createdAt} < ${new Date(now.getTime() - DRAFT_KEEP_MS).toISOString()}`));
  let drafts = 0;
  for (const { id } of stale) {
    const gone = await db.transaction(async (tx) => {
      const [imp] = await tx.select().from(imports).where(eq(imports.id, id)).for("update").limit(1);
      if (!imp || imp.state !== "draft") return null;
      await tx.delete(imports).where(eq(imports.id, id));
      await writeAudit(tx, { actor: { type: "system" }, action: "import.draft_expired", targetType: "import", targetId: id });
      return imp;
    });
    if (gone) {
      await dropFiles(gone.files);
      drafts++;
    }
  }
  const over = await db
    .select({ id: imports.id, files: imports.files })
    .from(imports)
    .where(and(inArray(imports.state, ["done", "failed"]), sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${imports.files}) f WHERE f->>'key' IS NOT NULL)`));
  for (const imp of over) await forgetFiles(db, imp);
  return { drafts, files: over.length };
}

export async function enqueueImportSweepOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "imports.sweep", "imports.sweep:boot");
}

export async function runImportSweep(db: Db, jobId: string, now: Date = new Date()) {
  await enqueueNextRun(db, "imports.sweep", jobId, new Date(now.getTime() + IMPORT_SWEEP_MS));
  return sweepImports(db, now);
}

async function dropFiles(files: readonly ImportFile[]): Promise<void> {
  for (const f of files) {
    if (!f.key) continue;
    try {
      await deleteObject(f.key);
    } catch (err) {
      console.warn(`[imports] could not delete ${f.key}:`, err instanceof Error ? err.message : err);
    }
  }
}

export function importName(imp: Pick<ImportRow, "files" | "kind">): string {
  if (imp.kind === "mailchimp") return imp.files.length > 1 ? `Mailchimp export, ${imp.files.length} files` : "Mailchimp export";
  const [first, ...rest] = imp.files;
  if (!first) return "An import";
  return rest.length ? `${first.name} and ${rest.length} more` : first.name;
}

const IMPORT_PAGE = 50;

export async function listImports(dbx: DbOrTx, limit = IMPORT_PAGE) {
  return dbx
    .select({
      id: imports.id,
      kind: imports.kind,
      state: imports.state,
      files: imports.files,
      totalRows: imports.totalRows,
      nextRow: imports.nextRow,
      added: imports.added,
      updated: imports.updated,
      unchanged: imports.unchanged,
      suppressed: imports.suppressed,
      skipped: imports.skipped,
      subscribed: imports.subscribed,
      createdAt: imports.createdAt,
      finishedAt: imports.finishedAt,
      byName: users.name,
    })
    .from(imports)
    .leftJoin(users, eq(users.id, sql`coalesce(${imports.confirmedBy}, ${imports.createdBy})`))
    .orderBy(desc(imports.createdAt), desc(imports.id))
    .limit(limit);
}

export async function importsPage(dbx: DbOrTx, opts: { after?: string | null; before?: string | null; limit?: number } = {}) {
  const limit = opts.limit ?? IMPORT_PAGE;
  const read = (raw: string | null | undefined) => {
    if (!raw) return null;
    const [k, id] = Buffer.from(raw, "base64url").toString("utf8").split("|");
    return k && id && !Number.isNaN(Date.parse(k)) ? { k, id } : null;
  };
  const back = read(opts.before);
  const after = back ? null : read(opts.after);
  const key = sql<string>`to_char(${imports.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const rows = await dbx
    .select({
      id: imports.id,
      kind: imports.kind,
      state: imports.state,
      files: imports.files,
      totalRows: imports.totalRows,
      nextRow: imports.nextRow,
      added: imports.added,
      updated: imports.updated,
      unchanged: imports.unchanged,
      suppressed: imports.suppressed,
      skipped: imports.skipped,
      subscribed: imports.subscribed,
      createdAt: imports.createdAt,
      finishedAt: imports.finishedAt,
      byName: users.name,
      k: key,
    })
    .from(imports)
    .leftJoin(users, eq(users.id, sql`coalesce(${imports.confirmedBy}, ${imports.createdBy})`))
    .where(
      after
        ? sql`(${imports.createdAt}, ${imports.id}) < (${after.k}::timestamptz, ${after.id})`
        : back
          ? sql`(${imports.createdAt}, ${imports.id}) > (${back.k}::timestamptz, ${back.id})`
          : undefined,
    )
    .orderBy(...(back ? [asc(imports.createdAt), asc(imports.id)] : [desc(imports.createdAt), desc(imports.id)]))
    .limit(limit + 1);
  const more = rows.length > limit;
  const page = back ? rows.slice(0, limit).reverse() : rows.slice(0, limit);
  const cursorOf = (r: { k: string; id: string } | undefined) => (r ? Buffer.from(`${r.k}|${r.id}`).toString("base64url") : null);
  return {
    rows: page.map(({ k: _k, ...r }) => r),
    next: back || more ? cursorOf(page.at(-1)) : null,
    prev: back ? (more ? cursorOf(page[0]) : null) : after ? cursorOf(page[0]) : null,
  };
}

export async function getImport(dbx: DbOrTx, id: string, opts: { problems?: number } = {}) {
  const [imp] = await dbx.select().from(imports).where(eq(imports.id, id)).limit(1);
  if (!imp) return null;
  const [topic] = imp.topicId ? await dbx.select({ id: topics.id, name: topics.name }).from(topics).where(eq(topics.id, imp.topicId)).limit(1) : [];
  const ids = [imp.confirmedBy, imp.createdBy].filter((x): x is string => Boolean(x));
  const people = ids.length ? await dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : [];
  const nameOf = (uid: string | null) => people.find((p) => p.id === uid)?.name ?? null;
  const problems = await dbx
    .select()
    .from(importProblems)
    .where(eq(importProblems.importId, id))
    .orderBy(asc(importProblems.fileIndex), asc(importProblems.line))
    .limit(opts.problems ?? 20);
  return { ...imp, topic: topic ?? null, confirmedByName: nameOf(imp.confirmedBy), createdByName: nameOf(imp.createdBy), problems };
}

export async function problemsCsv(dbx: DbOrTx, id: string): Promise<string | null> {
  const [imp] = await dbx.select({ files: imports.files }).from(imports).where(eq(imports.id, id)).limit(1);
  if (!imp) return null;
  const rows = await dbx
    .select()
    .from(importProblems)
    .where(and(eq(importProblems.importId, id)))
    .orderBy(asc(importProblems.fileIndex), asc(importProblems.line));
  const used = [...new Set(rows.map((r) => r.fileIndex))];
  const same = used.every((i) => JSON.stringify(imp.files[i]?.headers) === JSON.stringify(imp.files[used[0] ?? 0]?.headers));
  const width = Math.max(0, ...rows.map((r) => r.cells.length));
  const headers = same && used.length ? (imp.files[used[0]!]?.headers ?? []) : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  const lines = [csvLine(["File", "Line", "Problem", ...headers])];
  for (const r of rows) lines.push(csvLine([imp.files[r.fileIndex]?.name ?? "", r.line, ROW_REASON_COPY[r.reason as RowReason] ?? r.reason, ...r.cells]));
  return `${lines.join("\r\n")}\r\n`;
}
