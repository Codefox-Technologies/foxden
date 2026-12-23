import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { migrateDefinition, validateDefinition, type Issue } from "@codefoxai/pampas-core";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { definitionDiff } from "@/lib/builder/diff";
import { formKeysLocked } from "@/lib/forms/admin";
import { db, type DbOrTx } from "@/lib/db/client";
import { auditEvents, forms, formVersions, responses } from "@/lib/db/schema";
import { growthForms } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { env } from "@/lib/config/env";
import { sanitizeCss, type CssSanitizeResult } from "@/lib/sanitize/css";
import { DRAFT_PREVIEW_TTL_MS, mintDraftPreviewToken } from "@/lib/responses/preview";

export type FormRow = typeof forms.$inferSelect;
export type FormVersionRow = typeof formVersions.$inferSelect;
/** What sanitizeCss stripped from theme.customCss — surfaced to the saver. */
type CssReport = CssSanitizeResult["stripped"];

export class DefinitionInvalid extends Error {
  constructor(public issues: { path: string; code: string; message: string }[]) { super(issues.map((i) => `${i.path}: ${i.code}`).join("; ")); }
}

const EMPTY_DEFINITION = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [],
  screens: { thankYou: { title: "Thanks" } },
} as const;

export async function createEmptyForm(opts: {
  name: string;
  key: string;
  testMode: boolean;
  /** forms.createdBy — the dashboard's signed-in user; API-key creations leave it unset. */
  createdBy?: string;
  /** Audit actor override for non-user surfaces (REST/MCP); defaults to the user actor over `createdBy`. */
  actor?: Actor;
  /** Extra flat scalars merged into the audit meta (e.g. `{ keyLabel }`, plan 9 ruling 10). */
  auditMeta?: Record<string, string | number | boolean | null>;
}): Promise<{ formId: string }> {
  const validated = validateDefinition(EMPTY_DEFINITION);
  if (!validated.ok) throw new DefinitionInvalid(validated.issues);

  return db.transaction(async (tx) => {
    const formId = newId("frm");
    await tx.insert(forms).values({
      id: formId,
      key: opts.key,
      name: opts.name,
      workingDefinition: validated.definition,
      testMode: opts.testMode,
      createdBy: opts.createdBy,
    });
    await writeAudit(tx, {
      actor: opts.actor ?? { type: "user", id: opts.createdBy },
      action: "form.create",
      targetType: "form",
      targetId: formId,
      meta: { fields: 0, pages: 1, ...opts.auditMeta },
    });
    return { formId };
  });
}

export async function duplicateForm(formId: string, actor: Actor): Promise<{ formId: string; key: string }> {
  return db.transaction(async (tx) => {
    const [source] = await tx.select().from(forms).where(eq(forms.id, formId)).for("update");
    if (!source) throw new Error("form not found");

    let copyNumber = 1;
    let key = `${source.key}_copy`;
    while ((await tx.select({ id: forms.id }).from(forms).where(eq(forms.key, key)).limit(1)).length > 0) {
      copyNumber += 1;
      key = `${source.key}_copy${copyNumber}`;
    }

    const copyId = newId("frm");
    await tx.insert(forms).values({
      id: copyId,
      key,
      name: `${source.name} copy`,
      workingDefinition: source.workingDefinition,
      createdBy: actor.type === "user" ? actor.id : undefined,
    });
    await writeAudit(tx, {
      actor,
      action: "form.duplicate",
      targetType: "form",
      targetId: copyId,
      meta: { sourceFormId: source.id, fields: source.workingDefinition.fields.length },
    });
    return { formId: copyId, key };
  });
}

export async function importDefinition(input: unknown, opts: { key: string; name: string; testMode?: boolean; dev: boolean; createdBy?: string }): Promise<{ formId: string; stripped: string[] }> {
  const r = validateDefinition(migrateDefinition(input), { dev: opts.dev });
  if (!r.ok) throw new DefinitionInvalid(r.issues);
  const config = env();
  const cssResult = sanitizeCss(r.definition.theme.customCss, [config.FORMS_ORIGIN, config.BASE_URL]);
  const definition = { ...r.definition, theme: { ...r.definition.theme, customCss: cssResult.css } };
  const id = newId("frm");
  await db.insert(forms).values({ id, key: opts.key, name: opts.name, workingDefinition: definition, testMode: opts.testMode ?? false, createdBy: opts.createdBy });
  return {
    formId: id,
    stripped: [
      ...r.stripped,
      ...cssResult.stripped.map((entry) => `theme.customCss: stripped ${entry.reason} at ${entry.at}`),
    ],
  };
}

/** The service-side mirror of the route's 2 MB raw-body cap. */
const DEFINITION_MAX_BYTES = 2 * 1024 * 1024;

/** The highest revision a save can start from: `definition_revision` is an int4 and a save writes revision + 1. */
const REVISION_MAX = 2_147_483_646;

/**
 * The 2 MB cap guards callers whose payload never passed readJson. `coalesceAuditMs` is for the builder's autosave:
 * no second audit row while the same actor already has one for this form inside that window.
 */
export async function updateWorkingDefinition(
  formId: string,
  input: { definition: unknown; revision: number },
  actor: Actor,
  opts: { auditMeta?: Record<string, string | number | boolean | null>; coalesceAuditMs?: number; conn?: DbOrTx } = {},
): Promise<{ ok: true; revision: number; cssReport: CssReport } | { ok: false; code: "form_not_found" | "revision_conflict" | "definition_invalid" | "too_large"; issues?: Issue[] }> {
  if (JSON.stringify(input.definition ?? null).length > DEFINITION_MAX_BYTES) return { ok: false, code: "too_large" };
  const config = env();
  const conn = opts.conn ?? db;
  const r = validateDefinition(migrateDefinition(input.definition), { dev: config.NODE_ENV === "development" });
  if (!r.ok) return { ok: false, code: "definition_invalid", issues: r.issues };
  const cssResult = sanitizeCss(r.definition.theme.customCss, [config.FORMS_ORIGIN, config.BASE_URL]);
  const definition = { ...r.definition, theme: { ...r.definition.theme, customCss: cssResult.css } };
  const missed = async (): Promise<{ ok: false; code: "form_not_found" | "revision_conflict" }> => {
    const [cur] = await conn.select({ revision: forms.definitionRevision }).from(forms).where(eq(forms.id, formId)).limit(1);
    return { ok: false, code: cur ? "revision_conflict" : "form_not_found" };
  };
  if (!Number.isInteger(input.revision) || input.revision < 1 || input.revision > REVISION_MAX) return missed();
  const at = and(eq(forms.id, formId), eq(forms.definitionRevision, input.revision));
  const saved = await conn.transaction(async (tx) => {
    // The previous definition, for the audit's counts; the lock holds it until the UPDATE below.
    const [previous] = await tx.select({ definition: forms.workingDefinition }).from(forms).where(at).for("update");
    if (!previous) return null;
    // Keys freeze once live responses exist; the builder disables the input, and this holds for every caller.
    const previousKeys = new Map(previous.definition.fields.map((field) => [field.id, field.key]));
    const renamed: Issue[] = definition.fields.flatMap((field, index) => {
      const was = previousKeys.get(field.id);
      return was !== undefined && was !== field.key
        ? [{ path: `fields.${index}.key`, code: "key_locked", message: `field ${field.id} has live responses, so its key stays ${was}` }]
        : [];
    });
    if (renamed.length && await formKeysLocked(formId, tx)) return { issues: renamed };
    const updated = await tx.update(forms)
      .set({ workingDefinition: definition, definitionRevision: input.revision + 1, updatedAt: new Date() })
      .where(at)
      .returning({ revision: forms.definitionRevision });
    if (updated.length === 0) return null;
    const recent = opts.coalesceAuditMs
      ? await tx.select({ id: auditEvents.id }).from(auditEvents).where(and(
          eq(auditEvents.action, "form.definition_update"),
          gt(auditEvents.at, new Date(Date.now() - opts.coalesceAuditMs)),
          eq(auditEvents.targetId, formId),
          eq(auditEvents.actorType, actor.type),
          actor.id === undefined ? isNull(auditEvents.actorId) : eq(auditEvents.actorId, actor.id),
        )).limit(1)
      : [];
    if (recent.length === 0) {
      const diff = definitionDiff(previous.definition, definition);
      await writeAudit(tx, {
        actor,
        action: "form.definition_update",
        targetType: "form",
        targetId: formId,
        meta: { revision: updated[0].revision, fields: definition.fields.length, fieldsAdded: diff.fieldsAdded.length, fieldsRemoved: diff.fieldsRemoved.length, pages: definition.pages.length, ...opts.auditMeta },
      });
    }
    return updated[0].revision;
  });
  if (saved === null) return missed();
  if (typeof saved === "object") return { ok: false, code: "definition_invalid", issues: saved.issues };
  return { ok: true, revision: saved, cssReport: cssResult.stripped };
}

export async function loadPublished(key: string): Promise<{ form: FormRow; version: FormVersionRow } | null> {
  const [form] = await db.select({
    id: forms.id,
    key: forms.key,
    name: forms.name,
    status: forms.status,
    workingDefinition: forms.workingDefinition,
    definitionRevision: forms.definitionRevision,
    responsesRevision: forms.responsesRevision,
    publishedVersionId: forms.publishedVersionId,
    settings: forms.settings,
    allowedOrigins: forms.allowedOrigins,
    growthOrigins: growthForms.origins,
    customHeadHtml: forms.customHeadHtml,
    customHeadHosts: forms.customHeadHosts,
    testMode: forms.testMode,
    createdBy: forms.createdBy,
    createdAt: forms.createdAt,
    updatedAt: forms.updatedAt,
    passwordHash: forms.passwordHash,
    captchaTrippedAt: forms.captchaTrippedAt,
  }).from(forms)
    .leftJoin(growthForms, eq(growthForms.formId, forms.id))
    .where(eq(forms.key, key)).limit(1);
  if (!form || !form.publishedVersionId) return null;
  const [version] = await db.select().from(formVersions).where(eq(formVersions.id, form.publishedVersionId)).limit(1);
  // The embed allow list is the person's origins and the sites Growth shows a sign-up form on, which it keeps apart.
  const { growthOrigins, ...row } = form;
  if (version) return { form: { ...row, allowedOrigins: [...new Set([...row.allowedOrigins, ...(growthOrigins ?? [])])] }, version };
  return version ? { form, version } : null;
}

export async function renameForm(
  formId: string,
  actor: Actor,
  name: string,
  conn: DbOrTx = db,
): Promise<{ ok: true; name: string } | { ok: false; code: "name_required" | "form_not_found" }> {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, code: "name_required" };
  return conn.transaction(async (tx) => {
    const rows = await tx
      .update(forms)
      .set({ name: trimmed, updatedAt: new Date() })
      .where(eq(forms.id, formId))
      .returning({ id: forms.id });
    if (rows.length === 0) return { ok: false, code: "form_not_found" } as const;
    await writeAudit(tx, {
      actor,
      action: "form.update",
      targetType: "form",
      targetId: formId,
      meta: { changedFields: 1 },
    });
    return { ok: true, name: trimmed } as const;
  });
}

export async function deleteDraftForm(
  formId: string,
  actor: Actor,
  auditMeta?: Record<string, string | number | boolean | null>,
  keep?: (form: FormRow, tx: DbOrTx) => Promise<string | null>,
): Promise<{ ok: true; name: string } | { ok: false; code: "not_deletable"; reason?: string }> {
  return db.transaction(async (tx) => {
    const [form] = await tx.select().from(forms).where(eq(forms.id, formId)).for("update");
    if (!form || form.status !== "draft" || form.publishedVersionId) return { ok: false, code: "not_deletable" } as const;
    const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(responses).where(eq(responses.formId, formId));
    if (count > 0) return { ok: false, code: "not_deletable" } as const;
    const reason = await keep?.(form, tx);
    if (reason) return { ok: false, code: "not_deletable", reason } as const;
    await tx.delete(forms).where(eq(forms.id, formId));
    await writeAudit(tx, { actor, action: "form.delete", targetType: "form", targetId: formId, meta: { name: form.name, ...auditMeta } });
    return { ok: true, name: form.name } as const;
  });
}

export async function startDraftPreview(
  formId: string,
  actor: Actor,
  auditMeta?: Record<string, string | number | boolean | null>,
): Promise<{ url: string; revision: number; expiresAt: string } | null> {
  const [form] = await db
    .select({ key: forms.key, definitionRevision: forms.definitionRevision })
    .from(forms)
    .where(eq(forms.id, formId))
    .limit(1);
  if (!form) return null;
  const now = Date.now();
  const token = mintDraftPreviewToken(formId, now);
  await writeAudit(db, {
    actor,
    action: "form.preview_draft",
    targetType: "form",
    targetId: formId,
    meta: { revision: form.definitionRevision, ...auditMeta },
  });
  return {
    url: `${env().FORMS_ORIGIN}/f/${encodeURIComponent(form.key)}?preview=${encodeURIComponent(token)}`,
    revision: form.definitionRevision,
    expiresAt: new Date(now + DRAFT_PREVIEW_TTL_MS).toISOString(),
  };
}
