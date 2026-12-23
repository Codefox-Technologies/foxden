import type { AddressField, FormField } from "@/lib/db/schema";

/** A value is set on the person's field only when that field is empty (first touch). Client-safe. */

export const ADDRESS_FIELD_LIMITS = { count: 5, value: 200, param: 40, field: 60 } as const;

const PARAM = /^[a-z0-9_]{1,40}$/;

/**
 * The ad platforms' click ids: the same list as `CLICK_PARAMS` in `lib/paid/clicks.ts`, written out because that
 * file reaches the database and this one is client-safe.
 */
export const AD_CLICK_PARAMS = ["gclid", "gbraid", "wbraid", "fbclid", "li_fat_id", "msclkid"] as const;

/**
 * Names a form may not keep: the email links' handles (`gk`, `gr`, `gw`), the campaign tags (`utm_*`), the ad
 * platforms' click ids, and the names a sign-up already posts.
 */
const RESERVED = new Set<string>(["gk", "gr", "gw", "k", "v", "email", "started", "embed", "page", "post", "via", "site", "variant", "topic", "consent", "join", "state", "signup", ...AD_CLICK_PARAMS]);

/** Why a parameter's name may not be kept, or null. */
export function paramRefusal(name: string, fields: readonly Pick<FormField, "field" | "key">[]): string | null {
  if (!PARAM.test(name)) return `"${name}" is not a parameter's name: use lower-case letters, digits and _, at most ${ADDRESS_FIELD_LIMITS.param}.`;
  if (RESERVED.has(name) || name.startsWith("utm_")) return `${name} is taken: it is one of the names emails, ads or the form itself already put in an address.`;
  const own = fields.map((f) => (f.field === "attribute" ? (f.key ?? "").toLowerCase() : f.field));
  if (own.includes(name)) return `${name} is one of the form's own fields: a person types it, so it is not read from the address.`;
  return null;
}

export function readAddressFields(raw: unknown, fields: readonly Pick<FormField, "field" | "key">[]): AddressField[] | { error: string } {
  if (!Array.isArray(raw)) return { error: "address_fields is a list of { param, field }: the address's parameter, and the person's field it fills." };
  if (raw.length > ADDRESS_FIELD_LIMITS.count) return { error: `A form keeps at most ${ADDRESS_FIELD_LIMITS.count} address fields.` };
  const out: AddressField[] = [];
  for (const item of raw as Array<Record<string, unknown> | null>) {
    const param = typeof item?.param === "string" ? item.param.trim() : "";
    const field = typeof item?.field === "string" ? item.field.replace(/\s+/g, " ").trim() : "";
    const why = paramRefusal(param, fields);
    if (why) return { error: why };
    if (out.some((a) => a.param === param)) return { error: `${param} is kept twice: keep each parameter once.` };
    if (!field || field.length > ADDRESS_FIELD_LIMITS.field) return { error: `Name the field ${param} fills (an attribute of the person), in under ${ADDRESS_FIELD_LIMITS.field} characters.` };
    out.push({ param, field });
  }
  return out;
}

export const paramInput = (param: string): string => `param:${param}`;

/** A value as it is kept: trimmed, control characters dropped, at most 200 characters. */
export function cleanParam(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, ADDRESS_FIELD_LIMITS.value);
}

export function paramInputs(addressFields: readonly AddressField[], params: URLSearchParams): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const a of addressFields) {
    const value = cleanParam(params.get(a.param));
    if (value) out.push({ name: paramInput(a.param), value });
  }
  return out;
}

export function postedParams(addressFields: readonly AddressField[], values: FormData): Record<string, { value: string; field: string }> {
  const out: Record<string, { value: string; field: string }> = {};
  for (const a of addressFields) {
    const value = cleanParam(values.get(paramInput(a.param)));
    if (value) out[a.param] = { value, field: a.field };
  }
  return out;
}

/** The person's fields a sign-up's address fields fill, by attribute key (set only where the field is empty). */
export function paramFills(params: Readonly<Record<string, { value: string; field: string }>> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of Object.values(params ?? {})) if (p && p.value && p.field && !(p.field in out)) out[p.field] = p.value;
  return out;
}
