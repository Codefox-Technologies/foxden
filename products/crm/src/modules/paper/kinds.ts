import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { brands, dealPapers, deals, optionListItems, pipelines, proposals } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { changeOptionListItem, paperKindList, type OptionChange } from "@/modules/settings/option-lists";
import { getSettings, SettingsError } from "@/modules/settings/registry";
import { templateFor, type PaperFact, type TemplateMap } from "./config";
import { quoteNoOf } from "./quote-kind";
import { templateRefusal } from "./templates";

/**
 * The documents a pipeline's deals send: rows of its list `paper_kind:<pipelineId>` in
 * `option_list_items`. Role `closes` means a signed one closes the deal. A fresh install gets the NDA and
 * the closing SOW (scripts/bootstrap.mjs), and a new pipeline copies the kinds of the one it comes from.
 */
interface PaperKindRow {
  key: string;
  label: string;
  /** Signed, it closes the deal: the stamp and the sow_signed rules. */
  closesDeal: boolean;
  /** Its own Corsac template; null: the brand's, from paper_templates. */
  templateId: string | null;
  active: boolean;
  /** 1-based among the active kinds; null once archived. */
  position: number | null;
}

const rowOf = (r: typeof optionListItems.$inferSelect, position: number | null): PaperKindRow => ({
  key: r.key,
  label: r.label,
  closesDeal: r.role === "closes",
  templateId: r.templateId,
  active: r.active,
  position,
});

export async function pipelinePaperKinds(db: DbOrTx, pipelineId: string): Promise<PaperKindRow[]> {
  const rows = await db
    .select()
    .from(optionListItems)
    .where(eq(optionListItems.list, paperKindList(pipelineId)))
    .orderBy(asc(optionListItems.position), asc(optionListItems.label));
  const active = rows.filter((r) => r.active);
  return [...active.map((r, i) => rowOf(r, i + 1)), ...rows.filter((r) => !r.active).map((r) => rowOf(r, null))];
}

export async function dealPaperKinds(db: DbOrTx, dealId: string): Promise<PaperKindRow[]> {
  const [deal] = await db.select({ pipelineId: deals.pipelineId }).from(deals).where(eq(deals.id, dealId)).limit(1);
  return deal ? pipelinePaperKinds(db, deal.pipelineId) : [];
}

/** Only while its pipeline offers it: what may be prepared and sent. */
export async function dealPaperKind(db: DbOrTx, dealId: string, kind: string): Promise<PaperKindRow | null> {
  return (await dealPaperKinds(db, dealId)).find((k) => k.key === kind && k.active) ?? null;
}

/**
 * The kind may be archived. A signed quote closes the deal where the pipeline has no closing agreement
 * ready to be drawn: then it is the last thing the customer signs.
 */
export async function closesDeal(db: DbOrTx, dealId: string, kind: string): Promise<boolean> {
  if (quoteNoOf(kind) !== null) return !(await drawsClosing(db, dealId));
  return (await dealPaperKinds(db, dealId)).some((k) => k.key === kind && k.closesDeal);
}

async function drawsClosing(db: DbOrTx, dealId: string): Promise<boolean> {
  const [[brand], { paperTemplates }, kinds] = await Promise.all([
    db.select({ slug: brands.slug }).from(deals).innerJoin(pipelines, eq(pipelines.id, deals.pipelineId)).innerJoin(brands, eq(brands.id, pipelines.brandId)).where(eq(deals.id, dealId)).limit(1),
    getSettings(db),
    dealPaperKinds(db, dealId),
  ]);
  return kinds.some((k) => k.active && k.closesDeal && kindTemplate(k, paperTemplates, brand?.slug ?? null) !== null);
}

export async function allPaperKinds(db: DbOrTx): Promise<PaperKindRow[]> {
  const rows = await db
    .select({ item: optionListItems })
    .from(optionListItems)
    .innerJoin(pipelines, sql`${optionListItems.list} = 'paper_kind:' || ${pipelines.id}`)
    .orderBy(asc(pipelines.position), asc(pipelines.name), asc(optionListItems.position), asc(optionListItems.label));
  const seen = new Map<string, PaperKindRow>();
  for (const { item } of rows) if (!seen.has(item.key)) seen.set(item.key, rowOf(item, item.active ? item.position : null));
  return [...seen.values()];
}

/**
 * A row each, not a key once: a second pipeline's NDA may name its own template. For the checks that ask
 * Corsac about each template; nothing is drawn from an archived kind or pipeline, so those are left out.
 */
export async function activePaperKinds(db: DbOrTx): Promise<PaperKindRow[]> {
  const rows = await db
    .select({ item: optionListItems })
    .from(optionListItems)
    .innerJoin(pipelines, sql`${optionListItems.list} = 'paper_kind:' || ${pipelines.id}`)
    .where(and(eq(optionListItems.active, true), isNull(pipelines.archivedAt)))
    .orderBy(asc(pipelines.position), asc(pipelines.name), asc(optionListItems.position), asc(optionListItems.label));
  return rows.map(({ item }) => rowOf(item, item.position));
}

/**
 * The pipeline's first kind that closes the deal, else "closing paper". ponytail: the first closing kind;
 * with two, carry the signed kind on the evidence.
 */
export async function closingPaperName(db: DbOrTx, dealId: string): Promise<string> {
  // Closed by its quote: that is what came back signed.
  const [signed] = await db
    .select({ kind: dealPapers.kind })
    .from(deals)
    .innerJoin(dealPapers, eq(dealPapers.corsacDocumentId, deals.sowCorsacDocumentId))
    .where(eq(deals.id, dealId))
    .limit(1);
  if (signed && quoteNoOf(signed.kind) !== null) return paperKindLabel(db, signed.kind, dealId);
  return (await dealPaperKinds(db, dealId)).find((k) => k.closesDeal && k.active)?.label ?? "closing agreement";
}

export async function closingPaperWord(db: DbOrTx): Promise<string> {
  return (await allPaperKinds(db)).find((k) => k.closesDeal && k.active)?.label ?? "closing agreement";
}

export async function paperKindLabel(db: DbOrTx, kind: string, dealId?: string): Promise<string> {
  const quoteNo = quoteNoOf(kind);
  if (quoteNo !== null) {
    const [quote] = dealId ? await db.select({ prefix: proposals.quotePrefix }).from(proposals).where(and(eq(proposals.dealId, dealId), eq(proposals.quoteNo, quoteNo))).limit(1) : [];
    return `quote ${quote?.prefix ?? ""}${quoteNo}`;
  }
  const kinds = dealId ? await dealPaperKinds(db, dealId) : [];
  return kinds.find((k) => k.key === kind)?.label ?? (await allPaperKinds(db)).find((k) => k.key === kind)?.label ?? kind;
}

export function kindTemplate(kind: PaperKindRow, configured: readonly string[], brandSlug: string | null): string | null {
  return kind.templateId ?? templateFor(configured, brandSlug, kind.key);
}

/** The editable line of a template: purpose where its field map fills a purpose, else scope. */
export const subjectFactOf = (map: TemplateMap): Extract<PaperFact, "purpose" | "scope"> => (map.facts.purpose ? "purpose" : "scope");

const TEMPLATE_ID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * Admins only, at every call site; runs in the caller's transaction. A null `templateId` means the
 * brand's.
 */
export async function setPaperKind(
  tx: DbOrTx,
  actorUserId: string,
  input: Omit<OptionChange, "list" | "role"> & { pipelineId: string; closesDeal?: boolean; templateId?: string | null },
): Promise<PaperKindRow[]> {
  const { pipelineId, closesDeal: closes, templateId, ...change } = input;
  const list = paperKindList(pipelineId);
  const role = closes === undefined ? undefined : closes ? "closes" : null;
  if (change.add || change.label !== undefined || change.after !== undefined || change.archived !== undefined || role !== undefined) {
    await changeOptionListItem(tx, actorUserId, { ...change, list, ...(role !== undefined ? { role } : {}) });
  }
  if (templateId !== undefined) {
    const id = templateId?.trim() || null;
    if (id && !TEMPLATE_ID.test(id)) throw new SettingsError(`“${id}” is not a Corsac template id (doc_…).`);
    const key = (await pipelinePaperKinds(tx, pipelineId)).find((k) => k.key === change.key || k.label === change.key)?.key;
    if (!key) throw new SettingsError(`“${change.key}” is not an agreement kind of this pipeline; list_paper_kinds names them.`);
    await tx
      .update(optionListItems)
      .set({ templateId: id, updatedAt: new Date() })
      .where(and(eq(optionListItems.list, list), eq(optionListItems.key, key)));
    await writeAudit(tx, { actorUserId, action: "option_list.template_set", entityType: "option_list_item", entityId: `${list}:${key}`, after: { templateId: id } });
  }
  return pipelinePaperKinds(tx, pipelineId);
}

/**
 * A template this instance's Corsac key is not given is refused. Call it BEFORE `setPaperKind`'s
 * transaction opens, so no row is held while Corsac answers. Only a template that changes is asked about.
 */
export async function refusePaperKindTemplate(
  db: DbOrTx,
  input: { pipelineId: string; key: string; templateId?: string | null },
): Promise<void> {
  const id = input.templateId?.trim();
  if (!id) return;
  const kind = (await pipelinePaperKinds(db, input.pipelineId)).find((k) => k.key === input.key || k.label === input.key);
  if (id === kind?.templateId) return;
  const refusal = await templateRefusal(id);
  if (refusal) throw new SettingsError(refusal);
}
