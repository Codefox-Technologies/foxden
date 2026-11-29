import type { documents, fields, recipients, webhookDeliveries, webhooks } from "@/lib/db/schema";
import type { BatchProgress } from "@/lib/bulk/service";
import type { DocumentStatus } from "@/lib/lifecycle";

/**
 * /api/v1 response shapes — a strict whitelist over the DB rows. Credentials
 * and storage internals NEVER appear here: no signingToken (the signing-url
 * endpoint is the sanctioned path), no file keys, no verification token,
 * no sha256. Dates serialize as ISO strings. Every API task reuses these.
 */

type DocumentRow = typeof documents.$inferSelect;
type RecipientRow = typeof recipients.$inferSelect;
type FieldRow = typeof fields.$inferSelect;
type WebhookRow = typeof webhooks.$inferSelect;
type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export function toApiRecipient(r: RecipientRow) {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    role: r.role,
    orderIndex: r.orderIndex,
    authMethod: r.authMethod,
    roleName: r.roleName,
    sentAt: iso(r.sentAt),
    openedAt: iso(r.openedAt),
    viewedAt: iso(r.viewedAt),
    completedAt: iso(r.completedAt),
    declinedAt: iso(r.declinedAt),
    declineReason: r.declineReason,
    reminderCount: r.reminderCount,
  };
}

export function toApiField(f: FieldRow) {
  return {
    id: f.id,
    recipientId: f.recipientId,
    type: f.type,
    page: f.page,
    x: f.x,
    y: f.y,
    w: f.w,
    h: f.h,
    required: f.required,
    readOnly: f.readOnly,
    label: f.label,
    value: f.value,
    options: f.options,
    insertedAt: iso(f.insertedAt),
  };
}

/** NEVER the secret — it egresses only from create/rotate, straight off the mint. */
export function toApiWebhook(w: WebhookRow) {
  return {
    id: w.id,
    url: w.url,
    events: w.events,
    enabled: w.enabled,
    createdAt: w.createdAt.toISOString(),
  };
}

/** No payload and no webhookId — the §8 delivery-log shape, nothing more. */
export function toApiWebhookDelivery(d: WebhookDeliveryRow) {
  return {
    id: d.id,
    event: d.event,
    attempt: d.attempt,
    statusCode: d.statusCode,
    responseSnippet: d.responseSnippet,
    deliveredAt: iso(d.deliveredAt),
    createdAt: d.createdAt.toISOString(),
  };
}

export function toApiDocument(
  row: DocumentRow & { status: DocumentStatus },
  rcps?: RecipientRow[],
  flds?: FieldRow[],
) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    ordering: row.ordering,
    testMode: row.testMode,
    distribution: row.distribution,
    emailSubject: row.emailSubject,
    emailMessage: row.emailMessage,
    otpRequired: row.otpRequired,
    signersMayDelegate: row.signersMayDelegate,
    reminderCadenceDays: row.reminderCadenceDays,
    reminderCap: row.reminderCap,
    expiresAt: iso(row.expiresAt),
    createdAt: row.createdAt.toISOString(),
    sentAt: iso(row.sentAt),
    completedAt: iso(row.completedAt),
    declinedAt: iso(row.declinedAt),
    voidedAt: iso(row.voidedAt),
    ...(rcps !== undefined ? { recipients: rcps.map(toApiRecipient) } : {}),
    ...(flds !== undefined ? { fields: flds.map(toApiField) } : {}),
  };
}

/** A bulk batch's progress (migration 0030). Nothing here identifies a recipient: a failure names its row. */
export function toApiBatch(b: BatchProgress) {
  return {
    id: b.id,
    templateId: b.templateId,
    title: b.title,
    createdAt: b.createdAt.toISOString(),
    total: b.total,
    sent: b.sent,
    completed: b.completed,
    failed: b.failed,
    pending: b.pending,
    failures: b.failures,
  };
}
