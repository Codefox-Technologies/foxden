import { and, desc, eq, sql } from "drizzle-orm";
import type { FormDefinition } from "@codefoxai/pampas-core";
import { db } from "@/lib/db/client";
import { forms, formVersions, responses } from "@/lib/db/schema";

export interface FormListItem {
  id: string;
  key: string;
  name: string;
  status: string;
  testMode: boolean;
  updatedAt: Date;
  responseCount: number;
  publishedVersionNumber: number | null;
}

export interface BuilderSnapshot {
  definition: FormDefinition;
  revision: number;
  status: string;
  keysLocked: boolean;
  publishedVersionNumber: number | null;
  retention: { responseDays: number | null; fileDays?: number | null } | null;
}

/**
 * A form's field keys are locked once it has a live (non-test) response: exports,
 * webhooks and integrations name answers by key. The builder disables the key
 * input and a save that changes an existing field's key is refused.
 */
export async function formKeysLocked(formId: string, executor: Pick<typeof db, "select"> = db): Promise<boolean> {
  const rows = await executor
    .select({ id: responses.id })
    .from(responses)
    .where(and(eq(responses.formId, formId), eq(responses.testMode, false)))
    .limit(1);
  return rows.length > 0;
}

export async function getBuilderSnapshot(formId: string): Promise<BuilderSnapshot | null> {
  const [form] = await db.select().from(forms).where(eq(forms.id, formId)).limit(1);
  if (!form) return null;

  const [keysLocked, publishedVersion] = await Promise.all([
    formKeysLocked(formId),
    form.publishedVersionId
      ? db
          .select({ number: formVersions.number })
          .from(formVersions)
          .where(eq(formVersions.id, form.publishedVersionId))
          .limit(1)
      : Promise.resolve([]),
  ]);

  return {
    definition: form.workingDefinition,
    revision: form.definitionRevision,
    status: form.status,
    keysLocked,
    publishedVersionNumber: publishedVersion[0]?.number ?? null,
    retention: form.settings.retention ?? null,
  };
}

/** The builder snapshot is intentionally API-shaped and does not contain display metadata. */
export async function getBuilderFormName(formId: string): Promise<string | null> {
  const [form] = await db
    .select({ name: forms.name })
    .from(forms)
    .where(eq(forms.id, formId))
    .limit(1);
  return form?.name ?? null;
}

export interface FormDetail {
  id: string;
  key: string;
  name: string;
  status: string;
  testMode: boolean;
  publishedVersion: number | null;
  createdAt: Date;
  workingDefinition: FormDefinition;
  definitionRevision: number;
}

/**
 * One form for the keyed surfaces (GET /api/v1/forms/{id} and MCP's
 * `get_form`): the list summary columns plus the CURRENT working definition
 * and its revision — never the whole row (forms carries passwordHash and
 * other server-side columns). Null when the id is unknown.
 */
export async function getFormDetail(formId: string): Promise<FormDetail | null> {
  const [row] = await db
    .select({
      id: forms.id,
      key: forms.key,
      name: forms.name,
      status: forms.status,
      testMode: forms.testMode,
      publishedVersion: formVersions.number,
      createdAt: forms.createdAt,
      workingDefinition: forms.workingDefinition,
      definitionRevision: forms.definitionRevision,
    })
    .from(forms)
    .leftJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .where(eq(forms.id, formId))
    .limit(1);
  return row ?? null;
}

/** What the shell says about the form in front of you: the rail's group, the top bar's trail and its state chip. */
export interface FormFrame {
  id: string;
  name: string;
  status: string;
  publishedVersion: number | null;
  responseCount: number;
}

export async function getFormFrame(formId: string): Promise<FormFrame | null> {
  const [row] = await db
    .select({
      id: forms.id,
      name: forms.name,
      status: forms.status,
      publishedVersion: formVersions.number,
      // The forms list's count, so the rail and the list never disagree.
      responseCount: sql<number>`(select count(*) from ${responses} where ${responses.formId} = ${forms.id} and ${responses.status} <> 'draft' and ${responses.testMode} = false and ${responses.deletedAt} is null)::int`,
    })
    .from(forms)
    .leftJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .where(eq(forms.id, formId))
    .limit(1);
  return row ?? null;
}

export async function listForms(): Promise<FormListItem[]> {
  return db
    .select({
      id: forms.id,
      key: forms.key,
      name: forms.name,
      status: forms.status,
      testMode: forms.testMode,
      updatedAt: forms.updatedAt,
      responseCount: sql<number>`count(${responses.id}) filter (where ${responses.status} <> 'draft' and ${responses.testMode} = false and ${responses.deletedAt} is null)::int`,
      publishedVersionNumber: formVersions.number,
    })
    .from(forms)
    .leftJoin(responses, eq(responses.formId, forms.id))
    .leftJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .groupBy(forms.id, formVersions.number)
    .orderBy(desc(forms.updatedAt));
}
