import { isNotFound, TelnyxApiError, type TelnyxApi } from "@/lib/driver/telnyx/api";
import { AttachNotApplied } from "../not-applied";

/**
 * Numbers in Settings → Provider (stage 6 B3; plan 05 B.3, founder D22): attach a
 * number already on the account to Cape's TeXML app, or buy one.
 *
 *  - **Attach** is `PATCH /v2/phone_numbers/{id}` `connection_id`, proven by
 *    reading the number back, never by the 2xx. A number already on the app is
 *    left alone (nothing is sent). A number on another connection — a PBX,
 *    someone else's app — moves only when the admin said "move it".
 *  - **Buy** spends the operator's own Telnyx balance (D16: they hold the
 *    account and the bill). The search shows each number's cost; the order is
 *    placed with `connection_id` so the number arrives on the app; a background
 *    pass polls it (`orderState`) to active, requirements needed or failed.
 *  - **Countries with ordering requirements** (ZA: ID or company documents and
 *    a recent proof of address, vetted by a person) are never ordered here:
 *    Cape shows the list and links to Mission Control, and never collects a
 *    document (D22).
 */
export const MISSION_CONTROL_NUMBERS_URL = "https://portal.telnyx.com/";

export interface AccountNumber { id: string; phone_number: string; connection_id: string | null; connection_name?: string | null; status?: string | null }

export type AttachPlan =
  | { action: "already" }
  | { action: "patch"; from: string | null }
  | { action: "refuse"; code: "number_on_other_connection"; connectionId: string; connectionName: string | null };

/** What attaching would do, decided from the number as read. */
export function planAttach(number: AccountNumber, appId: string, move: boolean): AttachPlan {
  if (number.connection_id === appId) return { action: "already" };
  if (number.connection_id && !move) return { action: "refuse", code: "number_on_other_connection", connectionId: number.connection_id, connectionName: number.connection_name ?? null };
  return { action: "patch", from: number.connection_id };
}

export type AttachResult =
  | { status: "attached" | "already"; number: AccountNumber; from: string | null }
  | { status: "refused"; code: "number_on_other_connection"; connectionId: string; connectionName: string | null };

/** One account number by its Telnyx id, or null for the provider's 404. */
export async function readAccountNumber(api: TelnyxApi, phoneNumberId: string): Promise<AccountNumber | null> {
  try { return (await api.get<{ data: AccountNumber }>(`/v2/phone_numbers/${encodeURIComponent(phoneNumberId)}`)).data; }
  catch (error) { if (isNotFound(error)) return null; throw error; }
}

/** Attach one account number (as just read) to the app, read back. Throws when Telnyx answers 2xx but the number does not read back on the app. */
export async function attachNumber(api: TelnyxApi, appId: string, number: AccountNumber, move: boolean): Promise<AttachResult> {
  const path = `/v2/phone_numbers/${encodeURIComponent(number.id)}`;
  const plan = planAttach(number, appId, move);
  if (plan.action === "refuse") return { status: "refused", code: plan.code, connectionId: plan.connectionId, connectionName: plan.connectionName };
  if (plan.action === "already") return { status: "already", number, from: appId };
  await api.patchJson(path, { connection_id: appId });
  const after = (await api.get<{ data: AccountNumber }>(path)).data;
  if (after.connection_id !== appId) throw new AttachNotApplied("number_attach_read_back", after.phone_number, after.connection_id ?? "(none)", "the app");
  return { status: "attached", number: after, from: plan.from };
}

export interface Requirement { name: string; description: string | null }
export interface Offer { e164: string; region: string | null; upfrontCost: string; monthlyCost: string; currency: string }
export type SearchResult =
  | { country: string; orderable: true; numbers: Offer[] }
  | { country: string; orderable: false; requirements: Requirement[]; portalUrl: string };

/**
 * Numbers Cape may order for this country, with their costs — or, where Telnyx
 * lists ordering requirements for local numbers (ZA), those requirements and
 * the portal link instead. Reads only.
 */
export async function searchNumbers(api: TelnyxApi, query: { country: string; areaCode?: string; limit?: number }): Promise<SearchResult> {
  const req = await api.get<{ data: Array<{ regulatory_requirements?: Array<{ name?: string; description?: string }> }> }>("/v2/regulatory_requirements",
    { "filter[country_code]": query.country, "filter[phone_number_type]": "local", "filter[action]": "ordering" });
  const requirements = (req.data ?? []).flatMap(r => r.regulatory_requirements ?? []).map(r => ({ name: String(r.name ?? ""), description: r.description ?? null }));
  if (requirements.length) return { country: query.country, orderable: false, requirements, portalUrl: MISSION_CONTROL_NUMBERS_URL };
  const found = await api.get<{ data: Array<{ phone_number: string; region_information?: Array<{ region_type?: string; region_name?: string }>;
    cost_information?: { upfront_cost?: string; monthly_cost?: string; currency?: string } }> }>("/v2/available_phone_numbers", {
    "filter[country_code]": query.country, "filter[phone_number_type]": "local", "filter[features][]": "voice", "filter[limit]": String(query.limit ?? 10),
    ...(query.areaCode ? { "filter[national_destination_code]": query.areaCode } : {}) });
  return { country: query.country, orderable: true, numbers: (found.data ?? []).filter(n => n.cost_information?.upfront_cost !== undefined).map(n => {
    const where = (type: string) => n.region_information?.find(r => r.region_type === type)?.region_name ?? null;
    const region = [where("rate_center"), where("state")].filter(Boolean).join(", ") || null;
    return { e164: n.phone_number, region, upfrontCost: String(n.cost_information!.upfront_cost), monthlyCost: String(n.cost_information!.monthly_cost ?? "0"),
      currency: String(n.cost_information!.currency ?? "USD") };
  }) };
}

/**
 * The one number's offer as Telnyx quotes it now, or null when it is no longer
 * available. `filter[phone_number]` is a pattern (`contains` / `starts_with` /
 * `ends_with`, OpenAPI), not an exact match: its last seven digits narrow the
 * list, and only the exact number counts (seen live).
 */
export async function quoteNumber(api: TelnyxApi, country: string, e164: string): Promise<Offer | null> {
  const found = await api.get<{ data: Array<{ phone_number: string; cost_information?: { upfront_cost?: string; monthly_cost?: string; currency?: string } }> }>(
    "/v2/available_phone_numbers", { "filter[country_code]": country, "filter[phone_number][contains]": e164.slice(-7), "filter[features][]": "voice", "filter[limit]": "20" });
  const n = (found.data ?? []).find(x => x.phone_number === e164);
  if (!n?.cost_information?.upfront_cost) return null;
  return { e164, region: null, upfrontCost: String(n.cost_information.upfront_cost), monthlyCost: String(n.cost_information.monthly_cost ?? "0"),
    currency: String(n.cost_information.currency ?? "USD") };
}

export interface ProviderOrder { id: string; status: string; requirements_met?: boolean; phone_numbers?: Array<{ phone_number: string; status?: string; requirements_status?: string }> }
export type OrderState = "pending" | "active" | "requirements_needed" | "failed";

/** Place the order, assigned to the app at purchase. Sent once: a POST is never asked again (`api.ts`). */
export async function placeOrder(api: TelnyxApi, e164: string, appId: string): Promise<{ ok: true; order: ProviderOrder } | { ok: false; status: number; reason: string | null }> {
  try {
    const { data } = await api.postJson<{ data: ProviderOrder }>("/v2/number_orders", { phone_numbers: [{ phone_number: e164 }], connection_id: appId, customer_reference: "cape" });
    return { ok: true, order: data };
  } catch (error) {
    if (error instanceof TelnyxApiError && error.status >= 400 && error.status < 500) return { ok: false, status: error.status, reason: error.reason };
    throw error;
  }
}

/** What an order is, for Cape: `active` only once Telnyx says success; any number refused is `failed`; a requirement still open is `requirements_needed`. */
export function orderState(order: ProviderOrder): { state: OrderState; detail: string | null } {
  const numbers = order.phone_numbers ?? [];
  if (order.status === "failure" || numbers.some(n => n.status === "failure")) return { state: "failed", detail: numbers.find(n => n.status === "failure")?.requirements_status ?? null };
  if (order.status === "success") return { state: "active", detail: null };
  const open = numbers.find(n => n.requirements_status?.startsWith("requirement-info"));
  if (open || order.requirements_met === false) return { state: "requirements_needed", detail: open?.requirements_status ?? "requirements not met" };
  return { state: "pending", detail: null };
}

export async function readOrder(api: TelnyxApi, providerOrderId: string): Promise<ProviderOrder> {
  return (await api.get<{ data: ProviderOrder }>(`/v2/number_orders/${encodeURIComponent(providerOrderId)}`)).data;
}

/** The account's record of one number, by E.164 (null when it is not on the account). */
export async function findAccountNumber(api: TelnyxApi, e164: string): Promise<AccountNumber | null> {
  const { data } = await api.get<{ data: AccountNumber[] }>("/v2/phone_numbers", { "filter[phone_number]": e164 });
  return (data ?? []).find(n => n.phone_number === e164) ?? null;
}
