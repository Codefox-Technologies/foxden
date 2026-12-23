import { and, desc, eq, inArray, sql as dsql } from "drizzle-orm";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { auditEvents, forms, formVersions, responses, users } from "@/lib/db/schema";

/** Versions are immutable. One that was withdrawn stays refused (`closedState`, `submitDraft`). */

interface VersionRow {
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

export interface PublishedVersion {
  id: string;
  number: number;
  publishedAt: Date;
  responseCount: number;
  /** Stopped by a person when versions could still be withdrawn: it takes no answers. */
  withdrawn: boolean;
  live: boolean;
  /** Who published it, from the publish audit rows: a version row does not keep its author. */
  by: string | null;
}

/** The builder's History: the versions, which one is live, and who published each. */
export async function listPublishedVersions(formId: string): Promise<PublishedVersion[]> {
  const [versions, [form], publishes] = await Promise.all([
    listVersions(formId),
    db.select({ live: forms.publishedVersionId }).from(forms).where(eq(forms.id, formId)).limit(1),
    db
      .select({ version: dsql<number>`(${auditEvents.meta}->>'version')::int`, actorType: auditEvents.actorType, email: users.email, name: users.name })
      .from(auditEvents)
      // An assistant's publish names the person it acted for (`mcpActor`).
      .leftJoin(users, and(inArray(auditEvents.actorType, ["user", "mcp"]), eq(users.id, auditEvents.actorId)))
      .where(and(eq(auditEvents.action, "form.publish"), eq(auditEvents.targetId, formId))),
  ]);
  const by = new Map(publishes.map((row) => [row.version, row.name ?? row.email ?? (row.actorType === "apiKey" ? "An API key" : null)]));
  return versions.map(({ withdrawnAt, ...version }) => ({
    ...version,
    withdrawn: withdrawnAt !== null,
    live: version.id === form?.live && withdrawnAt === null,
    by: by.get(version.number) ?? null,
  }));
}

/** Bumps `definitionRevision`, so a concurrent builder save conflicts rather than silently overwriting this. */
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
