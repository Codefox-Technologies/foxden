"use server";

import { revalidatePath } from "next/cache";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { slugify } from "@codefox/shared/format/slug";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { writeAudit } from "@/modules/activities/service";
import {
  createTemplate,
  deleteTemplate,
  listTemplates,
} from "@/modules/messaging/templates";

// New template CRUD lives here (not the shared settings/actions.ts) so the
// existing updateTemplateAction stays put and this stays conflict-free.
// Permissions mirror updateTemplateAction: any signed-in user.

export interface CreateTemplateState {
  error?: string;
  ok?: boolean;
}

export async function createTemplateAction(
  _prev: CreateTemplateState,
  formData: FormData,
): Promise<CreateTemplateState> {
  const user = await requireUser();
  const brandId = String(formData.get("brandId") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const subject = String(formData.get("subject") ?? "").trim();
  const bodyHtml = String(formData.get("bodyHtml") ?? "").trim();
  const slug = slugify(String(formData.get("slug") ?? "").trim() || name);

  if (!brandId || !name || !subject || !bodyHtml) {
    return { error: "Brand, name, subject and body are all required." };
  }
  if (!slug) return { error: "Name needs a letter or number to build the slug." };

  try {
    await db.transaction(async (tx) => {
      const row = await createTemplate(tx, {
        brandId,
        name,
        slug,
        subject,
        bodyHtml,
        isActive: formData.get("isActive") === "on",
      });
      if (row) {
        await writeAudit(tx, {
          actorUserId: user.id,
          action: "template.created",
          entityType: "email_template",
          entityId: row.id,
          after: { slug, name, subject },
        });
      }
    });
  } catch (err) {
    // Through `isUniqueViolation`, not `err.code`: drizzle wraps the driver
    // error, so the SQLSTATE is on `.cause` and this branch never fired — a
    // duplicate slug reached the error boundary instead of this sentence.
    if (isUniqueViolation(err)) {
      return { error: `A template with slug "${slug}" already exists for this brand.` };
    }
    throw err;
  }

  revalidatePath("/settings/templates");
  return { ok: true };
}

export async function deleteTemplateAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("templateId") ?? "");
  await db.transaction(async (tx) => {
    const row = await deleteTemplate(tx, id);
    // Only audit a delete that actually removed a row.
    if (row) {
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "template.deleted",
        entityType: "email_template",
        entityId: id,
        before: { slug: row.slug, name: row.name, subject: row.subject },
      });
    }
  });
  revalidatePath("/settings/templates");
}

export interface TemplateOption {
  id: string;
  slug: string;
  name: string;
  subject: string;
  bodyHtml: string;
}

/** Active templates for the compose-surface picker (all brands). */
export async function listTemplatesAction(brandId?: string): Promise<TemplateOption[]> {
  await requireUser();
  const rows = await listTemplates(db, { brandId, activeOnly: true });
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    subject: r.subject,
    bodyHtml: r.bodyHtml,
  }));
}
