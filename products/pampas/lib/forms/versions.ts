import { and, desc, eq, sql as dsql } from "drizzle-orm";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { forms, formVersions, responses } from "@/lib/db/schema";

/**
 * The publication history behind /forms/{id}/versions — listing, withdrawal
 * and restore-into-the-working-copy, lifted out of the page and its server
 * actions so the dashboard, /api/v1 and MCP share one query and one audit
 * shape. `actor` is the attribution (plan 9 ruling 10).
 *
 * Versions are immutable: "withdraw" stamps `withdrawnAt` (the version stops
 * being offered) and "restore" copies a version's definition back over the
 * WORKING definition — neither rewrites a published version's rows, and
 * neither republishes.
 */

export interface VersionRow {
  id: string;
  number: number;
  publishedAt: Date;
  withdrawnAt: Date | null;
  /** Non-test responses recorded against this version. */
  responseCount: number;
}

/** A form's versions, newest first, with the non-test response count each carries. */
export async function listVersions(formId: string): Promise<VersionRow[]> {
  return db
    .select({
      id: formVersions.id,
      number: formVersions.number,
      publishedAt: formVersions.publishedAt,
      withdrawnAt: formVersions.withdrawnAt,
      // As every other count: submitted or edited, not a draft, not deleted, not a test.
      responseCount: dsql<number>`count(${responses.id}) filter (where ${responses.testMode} = false and ${responses.status} in ('submitted', 'edited') and ${responses.deletedAt} is null)::int`,
    })
    .from(formVersions)
    .leftJoin(responses, eq(responses.versionId, formVersions.id))
    .where(eq(formVersions.formId, formId))
    .groupBy(formVersions.id)
    .orderBy(desc(formVersions.number));
}

/** Stamp `withdrawnAt` on one version, closing the form when it is the live one. Scoped by (formId, versionId): another form's version is *missing*. */
export async function withdrawVersion(
  formId: string,
  actor: Actor,
  versionId: string,
): Promise<{ ok: true } | { ok: false; code: "version_not_found" }> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(formVersions)
      .set({ withdrawnAt: new Date() })
      .where(and(eq(formVersions.id, versionId), eq(formVersions.formId, formId)))
      .returning({ id: formVersions.id });
    if (rows.length === 0) return { ok: false, code: "version_not_found" } as const;
    // Withdrawing the live version closes the form: the link already refuses it, and the
    // status says so too, so every screen (and Reopen) agrees with what respondents see.
    await tx.update(forms)
      .set({ status: "closed", updatedAt: new Date() })
      .where(and(eq(forms.id, formId), eq(forms.publishedVersionId, versionId), eq(forms.status, "published")));
    await writeAudit(tx, {
      actor,
      action: "version.withdraw",
      targetType: "version",
      targetId: versionId,
      meta: { formId },
    });
    return { ok: true } as const;
  });
}

/**
 * Copy a version's definition back over the working definition, bumping
 * `definitionRevision` (so a concurrent builder save conflicts rather than
 * silently overwriting this). Nothing is published — the operator still
 * publishes to make it live.
 */
export async function restoreVersion(
  formId: string,
  actor: Actor,
  versionId: string,
): Promise<{ ok: true } | { ok: false; code: "version_not_found" }> {
  return db.transaction(async (tx) => {
    const [version] = await tx
      .select({ definition: formVersions.definition })
      .from(formVersions)
      .where(and(eq(formVersions.id, versionId), eq(formVersions.formId, formId)))
      .limit(1);
    if (!version) return { ok: false, code: "version_not_found" } as const;
    const rows = await tx
      .update(forms)
      .set({
        workingDefinition: version.definition,
        definitionRevision: dsql`${forms.definitionRevision} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(forms.id, formId))
      .returning({ id: forms.id });
    if (rows.length === 0) return { ok: false, code: "version_not_found" } as const;
    await writeAudit(tx, {
      actor,
      action: "version.restore",
      targetType: "version",
      targetId: versionId,
      meta: { formId, fields: version.definition.fields.length },
    });
    return { ok: true } as const;
  });
}
