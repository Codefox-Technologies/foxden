import { and, asc, eq } from "drizzle-orm";
import type { FormDefinition } from "@codefoxai/pampas-core";
import { readGrowthContext } from "@codefox/shared/contracts/pampas-growth.ts";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { type DestinationConfig, destinations, type ResponseMeta } from "@/lib/db/schema";

/**
 * The token is the browser's word until the server has read it, so it is read where a draft is made and kept on
 * the response (`meta.growth`). Drawing, validating and delivering all use the stored result, never what the
 * browser sends later.
 */
export type GrowthMeta = NonNullable<ResponseMeta["growth"]>;
export type GrowthConfig = Extract<DestinationConfig, { type: "growth" }>;

/** The form's enabled Growth destination, or null: the only forms a token means anything on. */
export async function growthDestinationOf(formId: string): Promise<GrowthConfig | null> {
  const [row] = await db
    .select({ config: destinations.config })
    .from(destinations)
    .where(and(eq(destinations.formId, formId), eq(destinations.type, "growth"), eq(destinations.enabled, true)))
    .orderBy(asc(destinations.createdAt), asc(destinations.id))
    .limit(1);
  return row?.config.type === "growth" ? row.config : null;
}

/** The fields a token's `skip` names, by the destination's own mapping. Never the address or the agreement, whatever the mapping says. */
function skippedFieldIds(config: GrowthConfig, skip: readonly string[], definition: FormDefinition): string[] {
  const never = new Set([config.emailFieldId, config.consentFieldId]);
  const have = new Set(definition.fields.map((f) => f.id));
  const mapping = (config.mapping ?? {}) as Record<string, string | undefined>;
  const ids = skip.flatMap((name) => {
    const id = Object.hasOwn(mapping, name) ? mapping[name] : undefined;
    return id && have.has(id) && !never.has(id) ? [id] : [];
  });
  return [...new Set(ids)];
}

/** Null for any reason at all, never an error: the form shows whole. */
export function verifyGrowthContext(
  config: GrowthConfig | null,
  form: { key: string },
  definition: FormDefinition,
  token: unknown,
  now?: Date,
): GrowthMeta | null {
  const secret = env().GROWTH_PAMPAS_SECRET;
  if (!secret || !config || typeof token !== "string") return null;
  const read = readGrowthContext(token, { form: form.key, secret, now });
  return read ? { id: read.id, skip: [...read.skip], fields: skippedFieldIds(config, read.skip, definition) } : null;
}

/** The stored context of a response, or null. Read from `meta`, which only the server writes. */
export function growthMetaOf(meta: ResponseMeta | null | undefined): GrowthMeta | null {
  const g = meta?.growth;
  return g && typeof g.id === "string" && Array.isArray(g.fields) ? g : null;
}

/** `meta` without the context, for every reader that is not Growth's own delivery. */
export function withoutGrowthContext<T extends ResponseMeta>(meta: T): T {
  if (!meta || !("growth" in meta)) return meta;
  const { growth: _growth, ...rest } = meta;
  return rest as T;
}

/** A rule's action on a left-out field is dropped: a `require` left behind would ask for a field nobody can see. */
export function withoutFields(def: FormDefinition, fieldIds: readonly string[]): FormDefinition {
  if (fieldIds.length === 0) return def;
  const gone = new Set(fieldIds);
  const fields = def.fields.filter((f) => !gone.has(f.id));
  const emptied = new Set(def.pages.filter((p) => def.fields.some((f) => f.pageId === p.id) && !fields.some((f) => f.pageId === p.id)).map((p) => p.id));
  const pages = def.pages.filter((p) => !emptied.has(p.id));
  if (pages.length === 0) return { ...def, fields };
  const logic = def.logic
    .map((rule) => ({ ...rule, then: rule.then.filter((a) => !("fieldId" in a && gone.has(a.fieldId)) && !(a.action === "jump" && emptied.has(a.pageId))) }))
    .filter((rule) => rule.then.length > 0);
  return { ...def, pages, fields, logic };
}
