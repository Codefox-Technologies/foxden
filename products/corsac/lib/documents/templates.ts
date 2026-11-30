import { and, asc, count, eq, inArray, isNull, max, sql } from "drizzle-orm";
import { appendEvent, type EventActor } from "@/lib/audit/log";
import type { Db, DbOrTx } from "@/lib/db/client";
import { documents, fields, recipients, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { getObject, putObject } from "@/lib/storage";
import { addField, type FieldType } from "./fields";
import { addRecipient, assertNoQueuedBulk } from "./recipients";
import { ROLE_LABELS, type RecipientRole } from "./roles";
import { InvalidStateError } from "./service";
import { playgroundOn } from "@/lib/playground";
import type { TemplateUsage } from "./template-view";

type DocumentRow = typeof documents.$inferSelect;
type AuthMethod = "email_link" | "email_link_otp";

async function requireDocumentRow(tx: DbOrTx, id: string): Promise<DocumentRow> {
  const [row] = await tx.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!row || row.deletedAt) throw new InvalidStateError(`document not found: ${id}`);
  return row;
}

/**
 * Deep-copies a document (any status) into a fresh `kind: 'template'`.
 * Recipients become placeholders, every one of them (CCs too): contact and role
 * are kept, `roleName` names the role (`placeholderRoleNames`), and no credential or lifecycle state crosses over:
 * instantiation re-mints tokens. Fields are copied re-pointed at the new
 * placeholder ids, and the source PDF is copied to the template's own key.
 */
export async function templatize(
  dbx: Db,
  docId: string,
  opts: { title?: string; actor?: EventActor } = {},
): Promise<{ templateId: string }> {
  return dbx.transaction(async (tx) => {
    const source = await requireDocumentRow(tx, docId);
    if (source.kind !== "document")
      throw new InvalidStateError(`only documents can be templatized: ${docId}`);
    if (!source.sourceFileKey)
      throw new InvalidStateError(`document has no source PDF: ${docId}`);
    // In the order every screen lists them (getDocumentDetail's), so "Signer 1" is the one shown first.
    const srcRecipients = await tx
      .select()
      .from(recipients)
      .where(eq(recipients.documentId, docId))
      .orderBy(asc(recipients.orderIndex));
    const srcFields = await tx.select().from(fields).where(eq(fields.documentId, docId));

    const templateId = newId("doc");
    const key = `originals/${templateId}.pdf`;
    await tx.insert(documents).values({
      id: templateId,
      kind: "template",
      title: opts.title ?? source.title,
      ownerId: source.ownerId,
      sourceFileKey: key,
      sourceFilename: source.sourceFilename,
      sourceSha256: source.sourceSha256,
      pageCount: source.pageCount,
      ordering: source.ordering,
      otpRequired: source.otpRequired,
      signersMayDelegate: source.signersMayDelegate,
      testMode: source.testMode,
      // A deep copy carries the WHOLE send configuration and the source's
      // sharing rung — a capture that silently reverts reminder policy or
      // visibility to defaults is a different document, not a copy.
      visibility: playgroundOn() ? "private" : source.visibility,
      finishTextVersion: source.finishTextVersion,
      reminderCadenceDays: source.reminderCadenceDays,
      reminderCap: source.reminderCap,
      emailSubject: source.emailSubject,
      emailMessage: source.emailMessage,
      consentTextVersion: source.consentTextVersion,
    });

    // Raw inserts by design: addRecipient would mint a signing token, and
    // placeholders must carry none. Every value is a straight copy of an
    // already-validated row, plus roleName: the binding key instantiation
    // matches on, named for what the role does ("Signer 2", "CC"), never for
    // who filled it on the source (#1049). The contact stays as the
    // placeholder's default; the sender renames a role in the builder.
    const placeholderIdBySourceId = new Map<string, string>();
    const roleNames = placeholderRoleNames(srcRecipients);
    for (const r of srcRecipients) {
      const id = newId("rcp");
      placeholderIdBySourceId.set(r.id, id);
      await tx.insert(recipients).values({
        id,
        documentId: templateId,
        name: r.name,
        email: r.email,
        role: r.role,
        orderIndex: r.orderIndex,
        signingToken: null,
        authMethod: withoutAccessCode(r.authMethod),
        roleName: roleNames.get(r.id)!,
      });
    }

    // addField re-runs full geometry/assignment validation against the new rows.
    // Signer-entered state never crosses into a template: value is stripped
    // unless the field is readOnly (sender-set default), and addField leaves
    // signatureImageKey/insertedAt null by construction.
    for (const f of srcFields) {
      await addField(tx, templateId, {
        recipientId: placeholderIdBySourceId.get(f.recipientId)!,
        type: f.type as FieldType,
        page: f.page,
        x: f.x,
        y: f.y,
        w: f.w,
        h: f.h,
        required: f.required,
        readOnly: f.readOnly,
        label: f.label ?? undefined,
        value: f.readOnly ? (f.value ?? undefined) : undefined,
        options: f.options ?? undefined,
      });
    }

    // putObject before the event append: a storage failure aborts the tx.
    await putObject(key, await getObject(source.sourceFileKey));
    await appendEvent(tx, { documentId: templateId, type: "created", payload: { kind: "template" }, actor: opts.actor });
    return { templateId };
  });
}

/**
 * A template role's name, from what the recipient does on the source: "Signer"
 * when there is one signer, "Signer 1", "Signer 2" in signing order when there
 * are more, and likewise "Approver", "Viewer" and "CC". Never the person's
 * name: a template saved from an NDA asked every later draft for the person
 * who signed the source (#1049). Unique by construction, so it is a binding key.
 */
export function placeholderRoleNames(
  rows: { id: string; role: string; orderIndex: number | null }[],
): Map<string, string> {
  // Stable, and no orderIndex (parallel signing, CCs) ties: Infinity - Infinity would be NaN.
  const last = Number.MAX_SAFE_INTEGER;
  const ordered = [...rows].sort((a, b) => (a.orderIndex ?? last) - (b.orderIndex ?? last));
  const total = new Map<string, number>();
  for (const r of ordered) total.set(r.role, (total.get(r.role) ?? 0) + 1);
  const seen = new Map<string, number>();
  const names = new Map<string, string>();
  for (const r of ordered) {
    const n = (seen.get(r.role) ?? 0) + 1;
    seen.set(r.role, n);
    const label = ROLE_LABELS[r.role as RecipientRole] ?? "Role";
    names.set(r.id, total.get(r.role) === 1 ? label : `${label} ${n}`);
  }
  return names;
}

export interface TemplateRoleSelector {
  /** The current role name (binding key). */
  roleName?: string;
  /** The placeholder's id — the unambiguous address when role names collide. */
  recipientId?: string;
}

export interface TemplateRolePatch {
  newRoleName?: string;
  name?: string;
  email?: string;
}

/**
 * Edits one template placeholder: the role name (the key instantiation binds
 * on) and/or the placeholder's display contact. Templates only — document
 * recipients go through editRecipient, which owns token rotation and
 * re-invites; placeholders carry neither, so this is a plain row update.
 *
 * Selection is by roleName, or by recipientId when role names collide
 * (legacy templates predating the uniqueness guards can hold duplicates).
 * A contact change appends the same recipient_updated event editRecipient
 * writes; a pure role-name rename is authoring-surface state, not ceremony
 * evidence, and appends nothing.
 */
export async function updateTemplateRole(
  dbx: Db,
  templateId: string,
  selector: TemplateRoleSelector,
  patch: TemplateRolePatch,
): Promise<typeof recipients.$inferSelect> {
  return dbx.transaction(async (tx) => {
    const doc = await requireDocumentRow(tx, templateId);
    if (doc.kind !== "template") throw new InvalidStateError(`not a template: ${templateId}`);
    if (patch.newRoleName === undefined && patch.name === undefined && patch.email === undefined)
      throw new InvalidStateError("nothing to change: pass a new role name, a name, or an email");
    const placeholders = await tx
      .select()
      .from(recipients)
      .where(eq(recipients.documentId, templateId));
    let target: (typeof placeholders)[number];
    if (selector.recipientId) {
      const byId = placeholders.find((p) => p.id === selector.recipientId);
      if (!byId)
        throw new InvalidStateError(`template has no placeholder ${selector.recipientId}`);
      target = byId;
    } else if (selector.roleName) {
      const matches = placeholders.filter((p) => p.roleName === selector.roleName);
      if (matches.length === 0)
        throw new InvalidStateError(`template has no role "${selector.roleName}"`);
      if (matches.length > 1)
        throw new InvalidStateError(
          `template role "${selector.roleName}" is ambiguous: multiple placeholders share it; ` +
            "address the placeholder by recipientId instead (get_template lists them)",
        );
      target = matches[0];
    } else {
      throw new InvalidStateError("pass a role name or a recipientId to select the placeholder");
    }
    let nextRoleName = target.roleName;
    if (patch.newRoleName !== undefined) {
      const next = patch.newRoleName.trim();
      if (!next) throw new InvalidStateError("the new role name must not be empty");
      if (placeholders.some((p) => p.id !== target.id && p.roleName === next))
        throw new InvalidStateError(`template already has a role "${next}"`);
      if (next !== target.roleName) await assertNoQueuedBulk(tx, templateId);
      nextRoleName = next;
    }
    const [updated] = await tx
      .update(recipients)
      .set({
        roleName: nextRoleName,
        name: patch.name ?? target.name,
        email: patch.email ?? target.email,
      })
      .where(eq(recipients.id, target.id))
      .returning();
    if (updated.name !== target.name || updated.email !== target.email) {
      await appendEvent(tx, {
        documentId: templateId,
        type: "recipient_updated",
        payload: {
          before: { name: target.name, email: target.email },
          after: { name: updated.name, email: updated.email },
        },
      });
    }
    return updated;
  });
}

export interface RoleBinding {
  roleName: string;
  name: string;
  email: string;
  authMethod?: AuthMethod;
}

export interface InstantiateInput {
  ownerId: string | null;
  title?: string;
  /** §8 direct-link seam: created-at-open docs pass 'direct_link'. Default 'email'. */
  distribution?: "email" | "direct_link";
  bindings: RoleBinding[];
  /** Keyed by the TEMPLATE's field ids. Allowed on text/checkbox fields only. */
  prefill?: Record<string, { value: string; readOnly?: boolean }>;
  /** The record in another suite app this document was made for; informational (an "Open in Fennec" link). */
  source?: { app: "fennec"; kind: "deal"; id: string };
  /** Attribution for the `created` event — e.g. an MCP key acting for its owner. */
  actor?: EventActor;
}

/**
 * Creates a fresh draft document from a template in one transaction: every
 * placeholder must be matched by exactly one binding on `roleName`, signers
 * get fresh tokens (via addRecipient), CCs stay CCs, fields are deep-copied
 * with recipient re-pointing and prefill applied, and the source PDF is
 * copied to the new document's key.
 */
export async function instantiate(
  dbx: DbOrTx, // a Tx caller (direct links) nests as a savepoint
  templateId: string,
  input: InstantiateInput,
): Promise<{ id: string }> {
  return dbx.transaction(async (tx) => {
    const template = await requireDocumentRow(tx, templateId);
    if (template.kind !== "template")
      throw new InvalidStateError(`not a template: ${templateId}`);
    if (!template.sourceFileKey)
      throw new InvalidStateError(`template has no source PDF: ${templateId}`);
    const placeholders = await tx.select().from(recipients).where(eq(recipients.documentId, templateId));
    const templateFields = await tx.select().from(fields).where(eq(fields.documentId, templateId));

    // Every placeholder bound exactly once; every binding names a real role.
    const bindingByRole = new Map<string, RoleBinding>();
    for (const b of input.bindings) {
      if (bindingByRole.has(b.roleName))
        throw new InvalidStateError(`duplicate binding for role "${b.roleName}"`);
      bindingByRole.set(b.roleName, b);
    }
    const roles = new Set<string>();
    for (const p of placeholders) {
      if (!p.roleName)
        throw new InvalidStateError(`template placeholder has no role name: ${p.id}`);
      if (roles.has(p.roleName))
        throw new InvalidStateError(`template role "${p.roleName}" is ambiguous: multiple placeholders share it`);
      roles.add(p.roleName);
      if (!bindingByRole.has(p.roleName))
        throw new InvalidStateError(`no binding for role "${p.roleName}"`);
    }
    for (const roleName of bindingByRole.keys()) {
      if (!roles.has(roleName))
        throw new InvalidStateError(`template has no role "${roleName}"`);
    }

    // Prefill is validated up front against the template's own fields.
    const templateFieldById = new Map(templateFields.map((f) => [f.id, f]));
    const prefill = input.prefill ?? {};
    for (const [fieldId, p] of Object.entries(prefill)) {
      const f = templateFieldById.get(fieldId);
      if (!f) throw new InvalidStateError(`prefill references unknown field: ${fieldId}`);
      if (f.type !== "text" && f.type !== "checkbox")
        throw new InvalidStateError(
          `prefill is only allowed on text and checkbox fields (${fieldId} is ${f.type})`,
        );
      if (f.type === "checkbox" && p.value !== "checked")
        throw new InvalidStateError(`checkbox prefill value must be "checked" (field ${fieldId})`);
    }

    const id = newId("doc");
    const key = `originals/${id}.pdf`;
    await tx.insert(documents).values({
      id,
      kind: "document",
      title: input.title ?? template.title,
      ownerId: input.ownerId,
      sourceFileKey: key,
      sourceFilename: template.sourceFilename,
      sourceSha256: template.sourceSha256,
      pageCount: template.pageCount,
      ordering: template.ordering,
      otpRequired: template.otpRequired,
      signersMayDelegate: template.signersMayDelegate,
      testMode: template.testMode,
      visibility: playgroundOn() ? "private" : template.visibility,
      finishTextVersion: template.finishTextVersion,
      reminderCadenceDays: template.reminderCadenceDays,
      reminderCap: template.reminderCap,
      distribution: input.distribution ?? "email",
      emailSubject: template.emailSubject,
      emailMessage: template.emailMessage,
      consentTextVersion: template.consentTextVersion,
      templateId,
      sourceApp: input.source?.app ?? null,
      sourceKind: input.source?.kind ?? null,
      sourceId: input.source?.id ?? null,
    });

    // addRecipient mints fresh sgn_ tokens for signers and keeps CC rows
    // token-free — exactly the re-issue semantics instantiation needs.
    const recipientIdByPlaceholderId = new Map<string, string>();
    for (const p of placeholders) {
      const b = bindingByRole.get(p.roleName!)!;
      const row = await addRecipient(tx, id, {
        name: b.name,
        email: b.email,
        role: p.role as RecipientRole,
        orderIndex: p.orderIndex ?? undefined,
        authMethod: b.authMethod ?? (withoutAccessCode(p.authMethod) as AuthMethod),
      });
      recipientIdByPlaceholderId.set(p.id, row.id);
    }

    for (const f of templateFields) {
      const p = prefill[f.id];
      await addField(tx, id, {
        recipientId: recipientIdByPlaceholderId.get(f.recipientId)!,
        type: f.type as FieldType,
        page: f.page,
        x: f.x,
        y: f.y,
        w: f.w,
        h: f.h,
        // A prefill the sender locks is the sender's value, so the signer is no
        // longer asked for it: a read-only field cannot be required.
        required: p?.readOnly ? false : f.required,
        readOnly: p?.readOnly ? true : f.readOnly,
        label: f.label ?? undefined,
        value: p ? p.value : (f.value ?? undefined),
        options: f.options ?? undefined,
      });
    }

    await putObject(key, await getObject(template.sourceFileKey));
    await appendEvent(tx, {
      documentId: id,
      type: "created",
      payload: { kind: "document" },
      actor: input.actor,
    });
    return { id };
  });
}

/**
 * What has been drawn from each template, for what deleting or archiving one
 * says first (`inUseWords`). Counted as the template's page counts "Documents
 * made from it": every document instantiate stamped with its id (bulk and
 * direct-link rows too) and not deleted. A document an agent owns came through
 * an integration's API key; one a person owns may have come either way, so it
 * is counted as theirs.
 */
export async function templateUsage(dbx: DbOrTx, templateIds: string[]): Promise<Map<string, TemplateUsage>> {
  if (templateIds.length === 0) return new Map();
  const agent = sql`${users.kind} = 'agent'`;
  const rows = await dbx
    .select({
      templateId: documents.templateId,
      drawn: count(),
      lastAt: max(documents.createdAt),
      byAgent: sql<number>`count(*) filter (where ${agent})`.mapWith(Number),
      byAgentLastAt: sql<Date | null>`max(${documents.createdAt}) filter (where ${agent})`.mapWith(documents.createdAt),
    })
    .from(documents)
    .leftJoin(users, eq(users.id, documents.ownerId))
    .where(and(inArray(documents.templateId, templateIds), isNull(documents.deletedAt)))
    .groupBy(documents.templateId);
  return new Map(rows.map(({ templateId, ...usage }) => [templateId!, usage]));
}

/**
 * An access code is one document's secret, shared out of band and kept only as
 * a hash on that document's signer, so a template cannot carry it. Saving a
 * document with one as a template used to copy the "needs a code" method
 * without a code, and every draft made from that template was refused ("The
 * access code must be 4 to 32 characters") with no field to enter one ().
 * A template's role signs by email link; a sender who wants a code sets
 * it on the draft, as on any document. Templates saved before keep working:
 * the read side drops the method too.
 */
function withoutAccessCode(method: string): string {
  return method === "email_link_code" ? "email_link" : method;
}

/** What `PATCH /api/v1/templates/{id}` and the `update_template` tool may change on a template in place. */
export interface TemplateMetaPatch {
  title?: string;
  emailSubject?: string | null;
  emailMessage?: string | null;
  otpRequired?: boolean;
  testMode?: boolean;
}

/**
 * Template metadata edits (spec §4: templates can be edited freely; structure goes through the recipient and field
 * paths). The caller has resolved the template and checked it is theirs; an empty patch writes nothing.
 */
export async function updateTemplateMeta(dbx: DbOrTx, templateId: string, patch: TemplateMetaPatch): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await dbx.update(documents).set(patch).where(and(eq(documents.id, templateId), eq(documents.kind, "template")));
}
