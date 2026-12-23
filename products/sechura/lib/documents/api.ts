import { z } from "zod/v3";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { resolveRecordRef } from "@/lib/api/lookups";
import { ApiError } from "@/lib/api/errors";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { listRenderedDocuments } from "./read";
import { requestRender } from "./render";
import { createTemplate, getTemplate, listTemplates, publishTemplateVersion } from "./templates";

/** Reads go through lib/documents/read.ts, so a document a caller couldn't fully read is absent here too. */

function parse<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}

const RecordRef = z.object({ record: z.string().min(1).max(100) }).passthrough();

export async function listDocumentsOp(actor: Actor, raw: unknown) {
  const input = parse(RecordRef, raw);
  return withReadSnapshot(async (tx) => {
    const recordId = await resolveRecordRef(tx, await loadAccessScope(tx, actor), input.record);
    return { documents: await listRenderedDocuments(tx, actor, recordId) };
  });
}

export async function requestRenderOp(actor: Actor, raw: unknown) {
  const input = parse(z.object({ record: z.string().min(1).max(100), template: z.string().uuid() }).strict(), raw);
  return withCommandTx(async (tx) => {
    const recordId = await resolveRecordRef(tx, await loadAccessScope(tx, actor), input.record);
    return requestRender({ tx, actor }, { recordId, templateId: input.template });
  });
}

export async function listTemplatesOp(actor: Actor) {
  return withReadSnapshot(async (tx) => ({ templates: await listTemplates(tx, actor) }));
}

export async function getTemplateOp(actor: Actor, raw: unknown) {
  const input = parse(z.object({ id: z.string() }).passthrough(), raw);
  return withReadSnapshot((tx) => getTemplate(tx, actor, input.id));
}

export async function createTemplateOp(actor: Actor, raw: unknown) {
  const input = parse(z.object({ key: z.string(), name: z.string(), objectType: z.string() }).strict(), raw);
  return withCommandTx(async (tx) => ({ template: await createTemplate({ tx, actor }, input) }));
}

export async function publishTemplateVersionOp(actor: Actor, raw: unknown) {
  const input = parse(z.object({ id: z.string(), body: z.string(), css: z.string().optional(), page: z.unknown().optional() }).strict(), raw);
  return withCommandTx(async (tx) => ({ version: await publishTemplateVersion({ tx, actor }, { templateId: input.id, body: input.body, css: input.css, page: input.page }) }));
}
