import { isDeepStrictEqual } from "node:util";
import { and, eq, sql as dsql } from "drizzle-orm";
import { validateDefinition, type FormDefinition } from "@codefoxai/pampas-core";
import { db, type Tx } from "@/lib/db/client";
import { forms, formVersions, responses, type FormSettings } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { definitionDiff, uploadsTightened, type DefinitionDiff } from "@/lib/builder/diff";
import { DefinitionInvalid } from "./service";
import { assertPublicFormsAllowed } from "./public-forms";
import { env } from "@/lib/config/env";
import { sanitizeCss } from "@/lib/sanitize/css";
import { storeFormOgImage } from "@/lib/og/store";

type PublishPreview = {
  /** False only when a published, not withdrawn, version exists and the working definition equals it exactly. */
  changed: boolean;
  diff: DefinitionDiff;
  /** The live version was withdrawn: the form takes no answers until a new version is published. */
  liveWithdrawn: boolean;
  draftsInFlight: number;
  nextVersion: number;
  warnings: PublishWarning[];
  revision: number;
};

type PublishWarning = "privacy_url_missing";

const PII_FIELD_TYPES = new Set(["email", "phone", "address", "signature", "file_upload"]);

function publishWarnings(definition: FormDefinition): PublishWarning[] {
  const collectsPii = definition.fields.some((field) => PII_FIELD_TYPES.has(field.type));
  return collectsPii && !definition.settings.privacy.url?.trim()
    ? ["privacy_url_missing"]
    : [];
}

/** Publishing demands an explicit retention choice and none is stored or supplied (§7/§10). */
export class RetentionRequired extends Error {}
export const DRAFT_CHANGED_MESSAGE = "The form changed since you reviewed it. Review it again.";
/** The draft was saved after the caller reviewed it; nothing was published. */
export class DraftChanged extends Error {
  constructor() {
    super(DRAFT_CHANGED_MESSAGE);
  }
}
/** The supplied retention choice is malformed (§10 bounds). */
export class RetentionInvalid extends Error {}

export type RetentionChoice = { responseDays: number | null; fileDays?: number | null };

function validDays(days: unknown): days is number {
  return typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= 3650;
}

/** §10: `responseDays` null (keep) or int 1…3650; `fileDays`, when present,
 * demands a non-null `responseDays` and (as an int) `fileDays ≤ responseDays` —
 * files never outlive the responses that own them. */
function validateRetention(retention: RetentionChoice): RetentionChoice {
  if (typeof retention !== "object" || retention === null) throw new RetentionInvalid("retention must be an object");
  const { responseDays, fileDays } = retention;
  if (responseDays !== null && !validDays(responseDays)) throw new RetentionInvalid("responseDays must be null or an integer between 1 and 3650");
  if (fileDays === undefined) return { responseDays };
  if (responseDays === null) throw new RetentionInvalid("fileDays requires a non-null responseDays");
  if (fileDays !== null && (!validDays(fileDays) || fileDays > responseDays)) throw new RetentionInvalid("fileDays must be null or an integer between 1 and responseDays");
  return { responseDays, fileDays };
}

function validateWorkingDefinition(definition: FormDefinition) {
  const config = env();
  const result = validateDefinition(definition, { dev: config.NODE_ENV === "development" });
  if (!result.ok) throw new DefinitionInvalid(result.issues);
  const cssResult = sanitizeCss(result.definition.theme.customCss, [config.FORMS_ORIGIN, config.BASE_URL]);
  return { ...result.definition, theme: { ...result.definition.theme, customCss: cssResult.css } };
}

export async function getPublishPreview(formId: string): Promise<PublishPreview | null> {
  const [form] = await db.select().from(forms).where(eq(forms.id, formId)).limit(1);
  if (!form) return null;
  const definition = validateWorkingDefinition(form.workingDefinition);
  const [previousRows, draftRows, maxRows] = await Promise.all([
    form.publishedVersionId
      ? db.select({ definition: formVersions.definition, withdrawnAt: formVersions.withdrawnAt })
          .from(formVersions)
          .where(eq(formVersions.id, form.publishedVersionId))
          .limit(1)
      : Promise.resolve([]),
    form.publishedVersionId
      ? db.select({ count: dsql<number>`count(*)::int` })
          .from(responses)
          .where(and(eq(responses.versionId, form.publishedVersionId), eq(responses.status, "draft")))
      : Promise.resolve([{ count: 0 }]),
    db.select({ max: dsql<number>`coalesce(max(${formVersions.number}), 0)::int` })
      .from(formVersions)
      .where(eq(formVersions.formId, formId)),
  ]);
  const previous = previousRows[0]?.definition ?? null;
  // A withdrawn live version takes no answers, so publishing the same definition again is a real
  // change (it opens the form), and nobody part-way through can still finish on it.
  const liveWithdrawn = previousRows[0]?.withdrawnAt != null;
  return {
    // A version snapshots exactly this definition (settings and theme included). The JSON round
    // trip drops `undefined` keys the way jsonb storage did; isDeepStrictEqual ignores key order.
    changed: previous === null || liveWithdrawn || !isDeepStrictEqual(JSON.parse(JSON.stringify(definition)), previous),
    diff: definitionDiff(previous, definition),
    liveWithdrawn,
    draftsInFlight: liveWithdrawn ? 0 : draftRows[0]?.count ?? 0,
    nextVersion: (maxRows[0]?.max ?? 0) + 1,
    warnings: publishWarnings(definition),
    revision: form.definitionRevision,
  };
}

export async function publishWithin(
  tx: Tx,
  formId: string,
  actor: Actor,
  opts?: { retention?: RetentionChoice; revision?: number },
) {
  assertPublicFormsAllowed(actor);
  const [form] = await tx.select().from(forms).where(eq(forms.id, formId)).for("update");
  if (!form) throw new Error("form not found");
  // Checked under the row lock that publishes: a save cannot slip in between this and the snapshot.
  if (opts?.revision !== undefined && opts.revision !== form.definitionRevision) throw new DraftChanged();
  const definition = validateWorkingDefinition(form.workingDefinition);
  // §7: publish validates an explicit retention choice. A supplied choice
  // merges into settings before the version snapshot; an already-stored
  // choice satisfies a republish without re-sending one (ruling 5).
  const settings: FormSettings = opts?.retention !== undefined
    ? { ...form.settings, retention: validateRetention(opts.retention) }
    : form.settings;
  if (settings.retention === undefined) throw new RetentionRequired("publishing requires an explicit retention choice");
  const [previousVersion] = form.publishedVersionId
    ? await tx.select().from(formVersions).where(eq(formVersions.id, form.publishedVersionId)).limit(1)
    : [];
  const [{ max }] = await tx.select({ max: dsql<number>`coalesce(max(${formVersions.number}), 0)::int` }).from(formVersions).where(eq(formVersions.formId, formId));
  const number = max + 1, versionId = newId("ver");
  const publishedAt = new Date();
  await tx.insert(formVersions).values({ id: versionId, formId, number, definition, publishedAt });
  if (previousVersion && uploadsTightened(previousVersion.definition, definition)) {
    await tx.update(formVersions)
      .set({ uploadsClosedAt: publishedAt })
      .where(eq(formVersions.id, previousVersion.id));
  }
  await tx.update(forms).set({ publishedVersionId: versionId, status: "published", settings, updatedAt: publishedAt }).where(eq(forms.id, formId));
  await writeAudit(tx, { actor, action: "form.publish", targetType: "form", targetId: formId, meta: { version: number, fields: definition.fields.length } });
  return { versionId, number, name: form.name, key: form.key, theme: definition.theme, definition };
}

export async function publishForm(
  formId: string,
  actor: Actor,
  opts?: { retention?: RetentionChoice; revision?: number },
): Promise<{ versionId: string; number: number }> {
  const published = await db.transaction((tx) => publishWithin(tx, formId, actor, opts));

  try {
    // Growth's round B: a form that is a longer Growth survey sends Growth the new version's questions.
    const { pairGrowthSurveysOf } = await import("@/lib/destinations/growth-survey");
    await pairGrowthSurveysOf({ id: formId, key: published.key, name: published.name }, { number: published.number, definition: published.definition });
  } catch (error) {
    console.error("Pairing a Growth survey failed after publish", { formId, error: error instanceof Error ? error.message : "unknown error" });
  }

  try {
    // The respondent sees the public title and the operator, never the admin name or "Pampas".
    await storeFormOgImage(formId, { name: published.name }, published.definition, { replace: true });
  } catch (error) {
    // The version snapshot is already committed. Social-image polish must
    // never roll back or misreport a successful publish.
    console.error("OG image rendering failed after publish", {
      formId,
      error: error instanceof Error ? error.message : "unknown error",
    });
  }

  return { versionId: published.versionId, number: published.number };
}

/** Does not unpin the published version: existing drafts still submit. */
export async function unpublishForm(
  formId: string,
  actor: Actor,
  /** Extra flat scalars merged into the audit meta (e.g. `{ keyLabel }`, plan 9 ruling 10). */
  auditMeta?: Record<string, string | number | boolean | null>,
): Promise<{ ok: true } | { ok: false; code: "form_not_found" }> {
  return db.transaction(async (tx) => {
    const rows = await tx.update(forms)
      .set({ status: "closed", updatedAt: new Date() })
      .where(eq(forms.id, formId))
      .returning({ publishedVersionId: forms.publishedVersionId });
    if (rows.length === 0) return { ok: false, code: "form_not_found" };
    await writeAudit(tx, {
      actor,
      action: "form.unpublish",
      targetType: "form",
      targetId: formId,
      meta: { versionId: rows[0].publishedVersionId, ...auditMeta },
    });
    return { ok: true };
  });
}

export async function reopenForm(
  formId: string,
  actor: Actor,
  auditMeta?: Record<string, string | number | boolean | null>,
): Promise<{ ok: true } | { ok: false; code: "not_reopenable" }> {
  assertPublicFormsAllowed(actor);
  return db.transaction(async (tx) => {
    const rows = await tx.update(forms)
      .set({ status: "published", updatedAt: new Date() })
      .where(and(eq(forms.id, formId), eq(forms.status, "closed"), dsql`${forms.publishedVersionId} is not null`,
        dsql`not exists (select 1 from ${formVersions} where ${formVersions.id} = ${forms.publishedVersionId} and ${formVersions.withdrawnAt} is not null)`))
      .returning({ publishedVersionId: forms.publishedVersionId });
    if (rows.length === 0) return { ok: false, code: "not_reopenable" };
    await writeAudit(tx, { actor, action: "form.reopen", targetType: "form", targetId: formId, meta: { versionId: rows[0]!.publishedVersionId, ...auditMeta } });
    return { ok: true };
  });
}
