import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { brands, deals, optionListItems, pipelines } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { changeOptionListItem, paperKindList, type OptionChange } from "@/modules/settings/option-lists";
import { getSettings, SettingsError } from "@/modules/settings/registry";
import { fieldMapFor, templateFor, type PaperFact, type TemplateMap } from "./config";
import { templateRefusal } from "./templates";

/**
 * The kinds of document a pipeline's deals send (DEAL-01, DEAL-11; the
 * configuration plan): rows of its list `paper_kind:<pipelineId>` in
 * `option_list_items`, edited with "Edit list…" on a deal's paper panel and
 * `set_paper_kind`. Each has its words (the label), whether a signed one closes
 * the deal (role `closes`), and its own Corsac template, else the brand's from
 * `paper_templates`. Migration 0171 wrote the NDA and the closing SOW on every
 * running instance, a fresh install gets the same two (scripts/bootstrap.mjs),
 * and a new pipeline copies the kinds of the one it comes from.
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

/** One pipeline's kinds: active in order, then archived. */
export async function pipelinePaperKinds(db: DbOrTx, pipelineId: string): Promise<PaperKindRow[]> {
  const rows = await db
    .select()
    .from(optionListItems)
    .where(eq(optionListItems.list, paperKindList(pipelineId)))
    .orderBy(asc(optionListItems.position), asc(optionListItems.label));
  const active = rows.filter((r) => r.active);
  return [...active.map((r, i) => rowOf(r, i + 1)), ...rows.filter((r) => !r.active).map((r) => rowOf(r, null))];
}

/** The kinds of a deal's pipeline. */
export async function dealPaperKinds(db: DbOrTx, dealId: string): Promise<PaperKindRow[]> {
  const [deal] = await db.select({ pipelineId: deals.pipelineId }).from(deals).where(eq(deals.id, dealId)).limit(1);
  return deal ? pipelinePaperKinds(db, deal.pipelineId) : [];
}

/** A deal's kind `kind`, while its pipeline offers it: what may be prepared and sent. */
export async function dealPaperKind(db: DbOrTx, dealId: string, kind: string): Promise<PaperKindRow | null> {
  return (await dealPaperKinds(db, dealId)).find((k) => k.key === kind && k.active) ?? null;
}

/** Whether a signed document of `kind` closes this deal (its pipeline's kind, archived or not). */
export async function closesDeal(db: DbOrTx, dealId: string, kind: string): Promise<boolean> {
  return (await dealPaperKinds(db, dealId)).some((k) => k.key === kind && k.closesDeal);
}

/** Every pipeline's kinds, each key once (the first pipeline's words): for a page or a report across pipelines. */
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
 * Every active kind of every pipeline, a row each, not a key once as
 * `allPaperKinds` gives them: a second pipeline's NDA may name its own
 * template. What the checks that ask Corsac about each template read
 * (Settings, and the daily `reportUnreadablePaperTemplates`); an archived
 * kind, or a kind of an archived pipeline, is drawn from by nothing, so it is not asked about.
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
 * What a deal's closing paper is called (N1): its pipeline's first
 * kind that closes the deal ("SOW" on Codefox's), else "closing paper". The
 * proposal, its task and push, the kickoff's title and the timeline say it.
 * ponytail: the first closing kind; with two, carry the signed kind on the evidence.
 */
export async function closingPaperName(db: DbOrTx, dealId: string): Promise<string> {
  return (await dealPaperKinds(db, dealId)).find((k) => k.closesDeal && k.active)?.label ?? "closing agreement";
}

/** What a signed closing paper is called across pipelines, for a page about all of them: the first kind that closes a deal ("SOW" on Codefox's), else "closing paper". */
export async function closingPaperWord(db: DbOrTx): Promise<string> {
  return (await allPaperKinds(db)).find((k) => k.closesDeal && k.active)?.label ?? "closing agreement";
}

/** A kind's word, from the lists; its key when no list names it any more. */
export async function paperKindLabel(db: DbOrTx, kind: string, dealId?: string): Promise<string> {
  const kinds = dealId ? await dealPaperKinds(db, dealId) : [];
  return kinds.find((k) => k.key === kind)?.label ?? (await allPaperKinds(db)).find((k) => k.key === kind)?.label ?? kind;
}

/** The template a kind is drawn from for a brand: the kind's own, else the brand's row of paper_templates. */
export function kindTemplate(kind: PaperKindRow, configured: readonly string[], brandSlug: string | null): string | null {
  return kind.templateId ?? templateFor(configured, brandSlug, kind.key);
}

/**
 * The editable line of a template: purpose where its field map fills a
 * purpose, else scope. It was a constant per kind (the NDA's purpose, the
 * SOW's scope); the template's own map says it now, so a kind an admin adds
 * needs nothing more.
 */
export const subjectFactOf = (map: TemplateMap): Extract<PaperFact, "purpose" | "scope"> => (map.facts.purpose ? "purpose" : "scope");

const TEMPLATE_ID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * One kind's change, as "Edit list…" on the paper panel and `set_paper_kind`
 * make it, in the caller's transaction: add, rename, move, archive, whether it
 * closes the deal (`closesDeal`) and its own template (`templateId`, null for
 * the brand's). Admins only, at every call site. Returns the pipeline's kinds.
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
 * A kind's own template is asked of Corsac as one saved in `paper_templates` is
 * (`templateRefusal`): one this instance's key is not given is refused. Called
 * by every caller of `setPaperKind` (Edit list…'s `paper-kind-actions.ts`, the
 * MCP `set_paper_kind` binding) BEFORE its transaction opens, so no row it
 * writes is held while Corsac answers. Only a template that changes is asked.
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

/** The line a deal's document of `kind` fills, from its template: what a preview drafts. */
export async function kindLine(db: DbOrTx, dealId: string, kind: string): Promise<"purpose" | "scope"> {
  const [deal] = await db
    .select({ brandSlug: brands.slug })
    .from(deals)
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .where(eq(deals.id, dealId))
    .limit(1);
  const row = await dealPaperKind(db, dealId, kind);
  const { paperTemplates, paperFields } = await getSettings(db);
  const templateId = row && deal ? kindTemplate(row, paperTemplates, deal.brandSlug) : null;
  return templateId ? subjectFactOf(fieldMapFor(paperFields, templateId)) : "scope";
}
