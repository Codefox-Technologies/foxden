import type { CrmWriteLayer } from "../server";
import type { WriteCaller } from "./kit";
import { db } from "@/db/client";
import { writeAudit } from "@/modules/activities/service";
import { createTemplate, deleteTemplate, updateTemplate } from "@/modules/messaging/templates";

/** Templates (all-user), audited to the caller like the UI actions. */
export function templateBindings({ actorUserId }: WriteCaller) {
  return {
    createTemplate: (input) =>
      db.transaction(async (tx) => {
        const slug =
          input.slug ||
          input.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "");
        const row = await createTemplate(tx, {
          brandId: input.brandId,
          name: input.name,
          slug,
          subject: input.subject,
          bodyHtml: input.bodyHtml,
          isActive: input.isActive,
        });
        if (row)
          await writeAudit(tx, {
            actorUserId,
            action: "template.created",
            entityType: "email_template",
            entityId: row.id,
            after: { slug, name: input.name, subject: input.subject },
          });
        return { templateId: row?.id ?? null };
      }),
    updateTemplate: (input) =>
      db.transaction(async (tx) => {
        const { id, ...patch } = input;
        const row = await updateTemplate(tx, id, patch);
        if (row)
          await writeAudit(tx, {
            actorUserId,
            action: "template.updated",
            entityType: "email_template",
            entityId: id,
            after: patch,
          });
        return { ok: Boolean(row) };
      }),
    deleteTemplate: (input) =>
      db.transaction(async (tx) => {
        const row = await deleteTemplate(tx, input.id);
        if (row)
          await writeAudit(tx, {
            actorUserId,
            action: "template.deleted",
            entityType: "email_template",
            entityId: input.id,
            before: { slug: row.slug, name: row.name },
          });
        return { ok: Boolean(row) };
      }),
  } satisfies Partial<CrmWriteLayer>;
}

