import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { apiKeys, auditEvents, destinations, forms, users } from "@/lib/db/schema";

/** `creatorEmail` null means the creator's row is gone; undefined means it is not known (only the label was recorded). */
function apiKeyActorName(label: string, creatorEmail: string | null | undefined): string {
  const key = `API key "${label}"`;
  if (creatorEmail === undefined) return key;
  return `${key}, created by ${creatorEmail ?? "a removed user"}`;
}

const ACTIVITY_LIMIT = 200;

/** A target's kind in words: the audit stores `apiKey`, a reader says "API key". */
const TARGET_NOUNS: Record<string, string> = {
  apiKey: "API key",
  instance: "workspace",
  instance_font: "font",
  theme_preset: "theme",
  pairing: "Customers connection",
};

/** A destination by its kind, as the Destinations page names it. */
const DESTINATION_NOUNS: Record<string, string> = {
  webhook: "webhook",
  email_notify: "email notification",
  auto_reply: "auto-reply",
  fennec: "Customers destination",
};

export interface ActivityRow {
  id: string;
  at: Date;
  /** User email — or "system" | "respondent" | "api key" | "mcp". */
  actorLabel: string;
  actorName: string | null;
  action: string;
  /** Form NAME for form targets (`Old name (deleted)`, `a deleted form`); otherwise the kind in words with its form (`webhook on Contact`) or its label (`API key "ci"`), else null — purged/deleted rows get the placeholder convention, never break. Null when the row has no target (system.* rows). */
  targetLabel: string | null;
  /** Form/response admin links when the ids allow; null otherwise. */
  targetHref: string | null;
  meta: Record<string, string | number | boolean | null>;
}

export async function listActivity(): Promise<ActivityRow[]> {
  const rows = await db
    .select()
    .from(auditEvents)
    .orderBy(desc(auditEvents.at))
    .limit(ACTIVITY_LIMIT);

  // A user acted, on screen (`user`) or through an MCP call (`mcp`, by the user the gateway named).
  const userIds = [...new Set(rows.flatMap((r) => ((r.actorType === "user" || r.actorType === "mcp") && r.actorId ? [r.actorId] : [])))];
  const userRows = userIds.length ? await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(inArray(users.id, userIds)) : [];
  const emailById = new Map(userRows.map((u) => [u.id, u.email]));
  const userNameById = new Map(userRows.map((u) => [u.id, u.name]));

  // A key acted (`apiKey`): named by its label and whose it is. Keys are revoked, never deleted, so the label stays.
  const keyIds = [...new Set(rows.flatMap((r) => (r.actorType === "apiKey" && r.actorId ? [r.actorId] : [])))];
  const keyRows = keyIds.length
    ? await db.select({ id: apiKeys.id, label: apiKeys.label, creatorEmail: users.email }).from(apiKeys)
      .leftJoin(users, eq(users.id, apiKeys.createdBy)).where(inArray(apiKeys.id, keyIds))
    : [];
  const keyNameById = new Map(keyRows.map((k) => [k.id, apiKeyActorName(k.label, k.creatorEmail)]));

  // A destination's kind and form: from the live row, or, once deleted, from the record of its creation.
  const destinationIds = [...new Set(rows.flatMap((r) => {
    if (r.targetType === "destination" && r.targetId) return [r.targetId];
    return typeof r.meta.destinationId === "string" ? [r.meta.destinationId] : [];
  }))];
  const destinationById = new Map<string, { formId: string; type: string }>();
  if (destinationIds.length) {
    const created = await db.select({ id: auditEvents.targetId, meta: auditEvents.meta }).from(auditEvents)
      .where(and(eq(auditEvents.action, "destination.create"), inArray(auditEvents.targetId, destinationIds)));
    for (const c of created) {
      if (c.id && typeof c.meta.formId === "string" && typeof c.meta.type === "string") destinationById.set(c.id, { formId: c.meta.formId, type: c.meta.type });
    }
    const live = await db.select({ id: destinations.id, formId: destinations.formId, type: destinations.type }).from(destinations).where(inArray(destinations.id, destinationIds));
    for (const d of live) destinationById.set(d.id, { formId: d.formId, type: d.type });
  }
  const formOf = (r: (typeof rows)[number]): string | undefined => {
    if (typeof r.meta.formId === "string") return r.meta.formId;
    const destinationId = r.targetType === "destination" ? r.targetId : r.meta.destinationId;
    return typeof destinationId === "string" ? destinationById.get(destinationId)?.formId : undefined;
  };

  // A form target by its id; anything else by the form it belongs to, so "a destination" says whose.
  const formIds = [...new Set(rows.flatMap((r) => {
    if (r.targetType === "form" && r.targetId) return [r.targetId];
    const formId = formOf(r);
    return formId ? [formId] : [];
  }))];
  const formRows = formIds.length ? await db.select({ id: forms.id, name: forms.name }).from(forms).where(inArray(forms.id, formIds)) : [];
  const nameById = new Map(formRows.map((f) => [f.id, f.name]));
  // A deleted form keeps the name its deletion recorded (`form.delete` carries it).
  const gone = formIds.filter((id) => !nameById.has(id));
  const deletedNames = gone.length
    ? await db.select({ id: auditEvents.targetId, meta: auditEvents.meta }).from(auditEvents)
      .where(and(eq(auditEvents.action, "form.delete"), inArray(auditEvents.targetId, gone)))
    : [];
  const deletedNameById = new Map(deletedNames.flatMap((d) => (d.id && typeof d.meta.name === "string" ? [[d.id, d.meta.name] as const] : [])));

  return rows.map((r) => {
    const actorLabel =
      r.actorType === "user" ? emailById.get(r.actorId ?? "") ?? "(removed user)" : r.actorType === "apiKey" ? "api key" : r.actorType;
    let targetLabel: string | null = null;
    let targetHref: string | null = null;
    if (r.targetType && r.targetId) {
      if (r.targetType === "form") {
        const name = nameById.get(r.targetId);
        const was = deletedNameById.get(r.targetId) ?? (typeof r.meta.name === "string" ? r.meta.name : undefined);
        targetLabel = name ?? (was ? `${was} (deleted)` : "a deleted form");
        targetHref = name === undefined ? null : `/forms/${r.targetId}/build`;
      } else {
        const destination = r.targetType === "destination" ? destinationById.get(r.targetId) : undefined;
        const noun = (destination && DESTINATION_NOUNS[destination.type]) ?? TARGET_NOUNS[r.targetType] ?? r.targetType.replace(/_/g, " ");
        const named = typeof r.meta.label === "string" && r.meta.label ? `${noun} "${r.meta.label}"` : null;
        const formId = formOf(r);
        const formName = formId ? nameById.get(formId) ?? deletedNameById.get(formId) : undefined;
        // Never a bare id: with nothing to name it by, the verb ("deleted a destination") says it all.
        targetLabel = named ?? (formName ? `${noun} on ${formName}` : null);
        if (r.targetType === "response" && typeof r.meta.formId === "string") {
          targetHref = `/forms/${r.meta.formId}/responses/${r.targetId}`;
        }
      }
    }
    const actorName = r.actorType === "mcp"
      ? userNameById.get(r.actorId ?? "") || emailById.get(r.actorId ?? "") || null
      : r.actorType === "apiKey"
        ? keyNameById.get(r.actorId ?? "") ?? (typeof r.meta.keyLabel === "string" ? apiKeyActorName(r.meta.keyLabel, undefined) : null)
        : null;
    return { id: r.id, at: r.at, actorLabel, actorName, action: r.action, targetLabel, targetHref, meta: r.meta };
  });
}
