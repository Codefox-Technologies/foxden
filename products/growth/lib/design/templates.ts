import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { templates } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { designContext, personValues } from "./context";
import { blankDocument, blockId, checkDocument, everyBlock, type EmailDocument, type Problem } from "./document";
import { mustFix, type Finding } from "./findings";
import { renderEmail } from "./render";
import { checkConditions } from "./conditions-server";
import { STARTERS, starterDocument, type StarterId } from "./starters";
import { withoutGoneQuotes } from "@/lib/listening/quotes-kept";

/**
 * Every save reads the document through `checkDocument`, renders it and refuses it while anything a save refuses is
 * in it.
 */

export const TEMPLATE_LIMITS = { name: 120, description: 300 } as const;

export type TemplateRow = typeof templates.$inferSelect;

export const UNTITLED = "Untitled email";

const NOT_FOUND = "No template has that id: list_templates, or the Templates page, names them.";
const ARCHIVED = "That template is archived. Duplicate it to work from it again.";
export const TEMPLATE_STALE = "This template changed since you read it. Read it again, and make the change on what it says now.";

function cleanName(raw: unknown): string | Refused {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name) return { error: "Give the template a name." };
  if (name.length > TEMPLATE_LIMITS.name) return { error: `Keep the name under ${TEMPLATE_LIMITS.name} characters.` };
  return name;
}

function cleanDescription(raw: unknown): string | Refused {
  const description = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (description.length > TEMPLATE_LIMITS.description) return { error: `Keep the description under ${TEMPLATE_LIMITS.description} characters.` };
  return description;
}

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

export function refusalFor(fixes: readonly Pick<Finding, "sentence" | "where">[]): string {
  const [first, ...rest] = fixes;
  const lead = first!.where && !first!.sentence.startsWith("The ") ? `${first!.where}: ${first!.sentence}` : first!.sentence;
  return rest.length ? `${lead} (and ${rest.length} more thing${rest.length === 1 ? "" : "s"} to fix before it can be saved)` : lead;
}

export type DocumentRefused = Refused & { problems: ReadonlyArray<Pick<Problem, "sentence" | "blockId" | "path">> };

export async function readForSave(db: DbOrTx, by: User, input: unknown, before: Pick<EmailDocument, "settings"> | null = null): Promise<DocumentRefused | { document: EmailDocument; findings: Finding[] }> {
  const ctx = await designContext(db);
  const { document: read, problems } = checkDocument(input, { attributeKeys: new Set(ctx.attributeKeys) });
  if (!read) return { error: refusalFor(problems), problems };
  // A document read from a sent campaign, or a pasted block, never brings a forgotten author's words back.
  const document = await withoutGoneQuotes(db, read);
  // A condition on Fennec's deals is theirs to add or change only while they may see revenue.
  const blocking = [...problems.filter((p) => p.level === "fix"), ...(await checkConditions(db, document, { by, before }))];
  if (blocking.length) return { error: refusalFor(blocking), problems: blocking };
  // Every block is read, whoever it shows to.
  const { findings } = renderEmail(document, { ...ctx, values: personValues(by, ctx.company.name), show: "every" });
  const fixes = mustFix(findings);
  if (fixes.length) return { error: refusalFor(fixes), problems: fixes };
  return { document, findings };
}

export async function listTemplates(db: DbOrTx, opts: { archived?: boolean } = {}): Promise<TemplateRow[]> {
  return db
    .select()
    .from(templates)
    .where(opts.archived ? isNotNull(templates.archivedAt) : isNull(templates.archivedAt))
    .orderBy(desc(templates.updatedAt), desc(templates.id));
}

/** One template, archived or not, or null. */
export async function getTemplate(db: DbOrTx, id: string): Promise<TemplateRow | null> {
  const [row] = await db.select().from(templates).where(eq(templates.id, id)).limit(1);
  return row ?? null;
}

/** A copy never shares ids with what it was copied from. */
export function freshIds(doc: EmailDocument): EmailDocument {
  const copy = structuredClone(doc);
  for (const { block } of everyBlock(copy)) block.id = blockId();
  return copy;
}

export async function createTemplate(
  db: Db,
  by: User,
  input: { name?: unknown; description?: unknown; starter?: unknown; document?: unknown },
): Promise<Refused | TemplateRow> {
  let starter: StarterId | null = null;
  let source: unknown = blankDocument();
  if (input.document !== undefined && input.starter !== undefined && input.starter !== "blank") return { error: "Start from a starter or from a document, not both." };
  if (input.starter !== undefined && input.starter !== "blank") {
    const doc = typeof input.starter === "string" ? starterDocument(input.starter) : null;
    if (!doc) return { error: `There is no starter called that. The starters are: blank, ${STARTERS.map((s) => s.id).join(", ")}.` };
    starter = input.starter as StarterId;
    source = freshIds(doc);
  } else if (input.document !== undefined) {
    source = input.document;
  }
  const fallbackName = starter ? STARTERS.find((s) => s.id === starter)!.name : UNTITLED;
  const name = cleanName(input.name === undefined || input.name === "" ? fallbackName : input.name);
  if (refused(name)) return name;
  const description = cleanDescription(input.description ?? (starter ? STARTERS.find((s) => s.id === starter)!.description : ""));
  if (refused(description)) return description;
  const read = await readForSave(db, by, source);
  if (refused(read)) return read;
  return db.transaction(async (tx) => {
    // A forgotten author's quote never comes back with a copy, read under a share lock here.
    const document = await withoutGoneQuotes(tx, read.document);
    const [row] = await tx
      .insert(templates)
      .values({ id: newId("tpl"), name, description, document, starter, createdBy: by.id, updatedBy: by.id })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "template.created", targetType: "template", targetId: row!.id, meta: { starter: starter ?? (input.document !== undefined ? "document" : "blank") } });
    return row!;
  });
}

export async function updateTemplate(
  db: Db,
  by: User,
  id: string,
  input: {
    name?: unknown;
    description?: unknown;
    document?: unknown;
    /** Asked under its lock: refused, with nothing changed, when it is not. */
    still?: (template: TemplateRow) => boolean;
  },
): Promise<Refused | TemplateRow> {
  const current = await getTemplate(db, id);
  if (!current) return { error: NOT_FOUND };
  if (current.archivedAt) return { error: ARCHIVED };
  const set: Partial<typeof templates.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    if (refused(name)) return name;
    if (name !== current.name) set.name = name;
  }
  if (input.description !== undefined) {
    const description = cleanDescription(input.description);
    if (refused(description)) return description;
    if (description !== current.description) set.description = description;
  }
  if (input.document !== undefined) {
    const read = await readForSave(db, by, input.document, current.document);
    if (refused(read)) return read;
    if (JSON.stringify(read.document) !== JSON.stringify(current.document)) set.document = read.document;
  }
  const fields = Object.keys(set).sort();
  if (!fields.length) return current;
  return db.transaction(async (tx) => {
    if (input.still) {
      const [locked] = await tx.select().from(templates).where(eq(templates.id, id)).for("update").limit(1);
      if (!locked || !input.still(locked)) return { error: TEMPLATE_STALE };
    }
    const [row] = await tx
      .update(templates)
      .set({ ...set, updatedBy: by.id, updatedAt: new Date() })
      .where(and(eq(templates.id, id), isNull(templates.archivedAt)))
      .returning();
    if (!row) return { error: ARCHIVED };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "template.updated", targetType: "template", targetId: id, meta: { fields: fields.join(",") } });
    return row;
  });
}

export async function duplicateTemplate(db: Db, by: User, id: string, input: { name?: unknown } = {}): Promise<Refused | TemplateRow> {
  const source = await getTemplate(db, id);
  if (!source) return { error: NOT_FOUND };
  const name = cleanName(input.name === undefined || input.name === "" ? `Copy of ${source.name}`.slice(0, TEMPLATE_LIMITS.name) : input.name);
  if (refused(name)) return name;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(templates)
      .values({ id: newId("tpl"), name, description: source.description, document: freshIds(source.document), starter: source.starter, createdBy: by.id, updatedBy: by.id })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "template.duplicated", targetType: "template", targetId: row!.id, meta: { from: source.id } });
    return row!;
  });
}

/** Nothing that used it changes. */
export async function archiveTemplate(db: Db, by: User, id: string): Promise<Refused | TemplateRow> {
  const current = await getTemplate(db, id);
  if (!current) return { error: NOT_FOUND };
  if (current.archivedAt) return current;
  return db.transaction(async (tx) => {
    const [row] = await tx.update(templates).set({ archivedAt: new Date(), updatedBy: by.id }).where(eq(templates.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "template.archived", targetType: "template", targetId: id });
    return row!;
  });
}
