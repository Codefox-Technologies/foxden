import { env } from "@/config/env";
import { OPEN_ENDED_SIZE } from "./prospect-filters";
import type {
  LushaCandidate,
  LushaCompany,
  LushaCompanyResponse,
  LushaContact,
  LushaEnrichResponse,
  LushaPersonQuery,
  LushaPreview,
  LushaProspectFilters,
  LushaRevealResponse,
  LushaSearchResponse,
} from "./types";

const ENDPOINT = "https://api.lusha.com/v3/contacts/search-and-enrich";
const COMPANY_ENDPOINT = "https://api.lusha.com/v3/companies/search-and-enrich";
const PROSPECT_SEARCH = "https://api.lusha.com/v3/contacts/prospecting";
const PROSPECT_ENRICH = "https://api.lusha.com/v3/contacts/enrich";

const RETRY_DELAY_MS = 500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One retry on a 5xx: the server failed before completing, so nothing was charged. `retryNetworkErrors`
 * also retries a network throw, safe only for free calls: on a paid reveal a dropped connection may have
 * already charged. 4xx and 429 are never retried. Never throws.
 */
const LUSHA_TIMEOUT_MS = 20_000;

export async function lushaFetch(
  url: string,
  init: RequestInit,
  opts: { retryNetworkErrors?: boolean; delayMs?: number } = {},
): Promise<Response | { networkError: string }> {
  const delay = opts.delayMs ?? RETRY_DELAY_MS;
  let netErr = "network error";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // undici otherwise gives up only after 300s, and every caller is a page render or a worker slot. The abort
      // takes the same `{ networkError }` path as a refused connection.
      const res = await fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(LUSHA_TIMEOUT_MS),
      });
      if (res.status >= 500 && res.status <= 599 && attempt === 0) {
        await sleep(delay);
        continue;
      }
      return res;
    } catch (e) {
      netErr = e instanceof Error ? e.message : "network error";
      if (opts.retryNetworkErrors && attempt === 0) {
        await sleep(delay);
        continue;
      }
      return { networkError: netErr };
    }
  }
  return { networkError: netErr };
}

export type LushaFailReason =
  | "not_configured"
  | "not_found"
  | "rate_limited"
  | "auth"
  | "error";

type LushaFailure = { ok: false; reason: LushaFailReason; detail?: string };

type LushaEnrichOutcome =
  | { ok: true; contact: LushaContact; creditsCharged: number; status?: string; statusReason?: string }
  | { ok: false; reason: LushaFailReason; detail?: string };

/**
 * Reveals emails and phones, so a hit charges credits (email 1, phone 5, company 1, about 7); a miss
 * charges nothing. Never throws. Data Waterfall runs by itself here when the account has it on, and the
 * per-call opt-out exists only on `/v3/contacts/enrich`. A waterfall match costs 8 credits a phone and 2
 * an email.
 */
export async function enrichPerson(query: LushaPersonQuery): Promise<LushaEnrichOutcome> {
  const apiKey = env().LUSHA_API_KEY;
  if (!apiKey) return { ok: false, reason: "not_configured" };

  // Paid: retry a 5xx but not a network throw, which may have charged.
  const r = await lushaFetch(ENDPOINT, {
    method: "POST",
    headers: { api_key: apiKey, "content-type": "application/json" },
    body: JSON.stringify({ contacts: [{ ...query }] }),
    cache: "no-store",
  });
  if ("networkError" in r) return { ok: false, reason: "error", detail: r.networkError };
  const res = r;

  if (res.status === 401 || res.status === 403) return { ok: false, reason: "auth" };
  if (res.status === 429) return { ok: false, reason: "rate_limited" };

  let body: LushaEnrichResponse;
  try {
    body = (await res.json()) as LushaEnrichResponse;
  } catch {
    return { ok: false, reason: "error", detail: `bad response (${res.status})` };
  }
  if (!res.ok) {
    const msg = (body as unknown as { message?: string }).message;
    return { ok: false, reason: "error", detail: msg ?? `http ${res.status}` };
  }

  const first = body.results?.[0];
  if (!first || "error" in first) return { ok: false, reason: "not_found" };
  return {
    ok: true,
    contact: first,
    creditsCharged: body.billing?.creditsCharged ?? 0,
    ...(body.status ? { status: body.status } : {}),
    ...(body.statusReason ? { statusReason: body.statusReason } : {}),
  };
}

export type LushaSearchOutcome =
  | {
      ok: true;
      requestId: string;
      total: number;
      page: number;
      candidates: LushaCandidate[];
      creditsCharged: number;
    }
  | LushaFailure;

interface LushaRevealedContact {
  contactId: string;
  contact: LushaContact | null;
  /** Lusha's code when there is no contact: NOT_FOUND, COMPLIANCE_RESTRICTED or ENRICH_FAILED. */
  error?: string;
}

type LushaRevealOutcome = { ok: true; revealed: LushaRevealedContact[]; creditsCharged: number } | LushaFailure;

/** The answer's body, or why there is none: the HTTP status and Lusha's own words, so a retired address says so. */
async function readAnswer<T>(r: Response | { networkError: string }): Promise<{ ok: true; body: T } | LushaFailure> {
  if ("networkError" in r) return { ok: false, reason: "error", detail: r.networkError };
  const body = (await r.json().catch(() => null)) as (T & { message?: string }) | null;
  if (r.ok) return body ? { ok: true, body } : { ok: false, reason: "error", detail: `bad response (${r.status})` };
  return {
    ok: false,
    reason: r.status === 401 || r.status === 403 ? "auth" : r.status === 429 ? "rate_limited" : "error",
    detail: body?.message ? `http ${r.status}: ${body.message}` : `http ${r.status}`,
  };
}

/** Whether Lusha itself holds the field; undefined when the preview does not say. */
function holds(p: LushaPreview, field: "emails" | "phones"): boolean | undefined {
  if (!p.has && !p.canReveal) return undefined;
  return Boolean(
    p.has?.includes(field) ||
      p.canReveal?.some((c) => c.field === field && c.source === "lusha" && c.availability === "available"),
  );
}

function toCandidate(p: LushaPreview, filters: LushaProspectFilters): LushaCandidate {
  const hasEmails = holds(p, "emails");
  const hasPhones = holds(p, "phones");
  return {
    contactId: p.id!,
    name: [p.firstName, p.lastName].filter(Boolean).join(" ") || undefined,
    jobTitle: p.jobTitle?.title,
    companyName: p.company?.name,
    fqdn: p.company?.domain,
    hasEmails,
    hasWorkEmail: filters.onlyWithWorkEmail ? true : hasEmails === false ? false : undefined,
    hasMobilePhone: filters.onlyWithMobile ? true : hasPhones === false ? false : undefined,
    hasPhones,
  };
}

/** An answer whose shape we do not know is a failure, never "nobody found". */
const NO_RESULTS: LushaFailure = { ok: false, reason: "error", detail: "Lusha's answer has no results in it" };

/**
 * Candidates without an email or phone: a reveal needs only their ids. Charges a small fee per page. Never
 * throws.
 */
export async function searchProspects(
  filters: LushaProspectFilters,
  page = 0,
  size = 40,
): Promise<LushaSearchOutcome> {
  const apiKey = env().LUSHA_API_KEY;
  if (!apiKey) return { ok: false, reason: "not_configured" };

  const contactsInclude: Record<string, unknown> = {};
  if (filters.jobTitles?.length) {
    contactsInclude.jobTitles = filters.jobTitles;
    // Lusha's default is "similar", which also returns related titles.
    contactsInclude.jobTitlesMatchType = "contains";
  }
  if (filters.seniority?.length) contactsInclude.seniorityIds = filters.seniority;
  if (filters.departments?.length) contactsInclude.departments = filters.departments;
  if (filters.locations?.length)
    contactsInclude.locations = filters.locations.map((country) => ({ country }));
  const held = [
    ...(filters.onlyWithMobile ? ["mobile_phone"] : []),
    ...(filters.onlyWithWorkEmail ? ["work_email"] : []),
  ];
  if (held.length) contactsInclude.existingDataPoints = held;
  if (held.length > 1) contactsInclude.existingDataPointsCondition = "and";

  const companiesInclude: Record<string, unknown> = {};
  if (filters.industries?.length) companiesInclude.industriesLabels = filters.industries;
  if (filters.companySizes?.length)
    // Lusha's top range has no max.
    companiesInclude.sizes = filters.companySizes.map(({ min, max }) => (max >= OPEN_ENDED_SIZE ? { min } : { min, max }));
  if (filters.companyDomains?.length) companiesInclude.domains = filters.companyDomains;
  if (filters.companyLocations?.length)
    companiesInclude.locations = filters.companyLocations.map((country) => ({ country }));

  const filterBody: Record<string, unknown> = {};
  if (Object.keys(contactsInclude).length) filterBody.contacts = { include: contactsInclude };
  if (Object.keys(companiesInclude).length) filterBody.companies = { include: companiesInclude };
  if (!Object.keys(filterBody).length) return { ok: false, reason: "error", detail: "no filters" };

  // A page costs credits: retry a 5xx but not a network throw, which may have charged.
  const answer = await readAnswer<LushaSearchResponse>(
    await lushaFetch(PROSPECT_SEARCH, {
      method: "POST",
      headers: { api_key: apiKey, "content-type": "application/json" },
      // Lusha takes a size of 10 to 100 and at most page 1000.
      body: JSON.stringify({
        pagination: { page: Math.min(1000, Math.max(0, page)), size: Math.min(100, Math.max(10, size)) },
        filters: filterBody,
        ...(filters.maxPerCompany ? { options: { maxContactsPerCompany: filters.maxPerCompany } } : {}),
      }),
      cache: "no-store",
    }),
  );
  if (!answer.ok) return answer;
  const { requestId, pagination, results, billing } = answer.body;
  if (!Array.isArray(results)) return NO_RESULTS;
  return {
    ok: true,
    requestId: requestId ?? "",
    total: pagination?.total ?? 0,
    page: pagination?.page ?? page,
    candidates: results.filter((p) => p.id && !p.error).map((p) => toCandidate(p, filters)),
    creditsCharged: billing?.creditsCharged ?? 0,
  };
}

/** Lusha's limit for one reveal. */
const MAX_REVEAL = 100;

/**
 * Spends credits per data point. Null for a person Lusha could not reveal, with its reason. Never throws.
 * Data Waterfall is off here, though the account has it on: a provider's phone costs 8 credits and its email
 * 2, more than an import says it costs, and a slow provider answers later, in a job nobody here polls.
 */
export async function revealProspects(contactIds: string[]): Promise<LushaRevealOutcome> {
  const apiKey = env().LUSHA_API_KEY;
  if (!apiKey) return { ok: false, reason: "not_configured" };
  if (!contactIds.length) return { ok: true, revealed: [], creditsCharged: 0 };
  if (contactIds.length > MAX_REVEAL)
    return { ok: false, reason: "error", detail: `Lusha reveals at most ${MAX_REVEAL} people at a time; nothing was revealed or charged` };

  // Paid: retry a 5xx but not a network throw, which may have charged.
  const answer = await readAnswer<LushaRevealResponse>(
    await lushaFetch(PROSPECT_ENRICH, {
      method: "POST",
      headers: { api_key: apiKey, "content-type": "application/json" },
      body: JSON.stringify({ ids: contactIds, reveal: ["emails", "phones"], waterfallEnabled: false }),
      cache: "no-store",
    }),
  );
  if (!answer.ok) return answer;
  if (!Array.isArray(answer.body.results)) return NO_RESULTS;
  const revealed = answer.body.results.map(({ error, ...contact }, i): LushaRevealedContact => {
    const contactId = contact.id ?? contactIds[i] ?? "";
    return error ? { contactId, contact: null, error: error.code ?? error.message } : { contactId, contact };
  });
  return { ok: true, revealed, creditsCharged: answer.body.billing?.creditsCharged ?? 0 };
}

const USAGE_ENDPOINT = "https://api.lusha.com/v3/account/usage";

export interface LushaUsage {
  total: number;
  used: number;
  remaining: number;
}

/** Costs no credits. Lusha allows about 5 a minute. Never throws. */
export async function getAccountUsage(): Promise<{ ok: true; usage: LushaUsage } | LushaFailure> {
  const apiKey = env().LUSHA_API_KEY;
  if (!apiKey) return { ok: false, reason: "not_configured" };
  // Free: retry a 5xx and a network throw.
  const answer = await readAnswer<{ credits?: Partial<LushaUsage> }>(
    await lushaFetch(USAGE_ENDPOINT, { headers: { api_key: apiKey }, cache: "no-store" }, { retryNetworkErrors: true }),
  );
  if (!answer.ok) return answer;
  const c = answer.body.credits;
  if (!c) return { ok: false, reason: "error", detail: "Lusha's answer has no credits in it" };
  return { ok: true, usage: { total: c.total ?? 0, used: c.used ?? 0, remaining: c.remaining ?? 0 } };
}

export type LushaCompanyQuery = { domain: string } | { name: string };

type LushaCompanyOutcome =
  | { ok: true; company: LushaCompany; creditsCharged: number }
  | { ok: false; reason: LushaFailReason; detail?: string };

/**
 * By domain (preferred) or name. Charges about 1 to 2 credits on a hit, so a 5xx is retried but not a
 * network throw. Never throws.
 */
export async function enrichCompanyLusha(query: LushaCompanyQuery): Promise<LushaCompanyOutcome> {
  const apiKey = env().LUSHA_API_KEY;
  if (!apiKey) return { ok: false, reason: "not_configured" };

  const r = await lushaFetch(COMPANY_ENDPOINT, {
    method: "POST",
    headers: { api_key: apiKey, "content-type": "application/json" },
    body: JSON.stringify({ companies: [{ ...query }] }),
    cache: "no-store",
  });
  if ("networkError" in r) return { ok: false, reason: "error", detail: r.networkError };
  const res = r;

  if (res.status === 401 || res.status === 403) return { ok: false, reason: "auth" };
  if (res.status === 429) return { ok: false, reason: "rate_limited" };

  let body: LushaCompanyResponse;
  try {
    body = (await res.json()) as LushaCompanyResponse;
  } catch {
    return { ok: false, reason: "error", detail: `bad response (${res.status})` };
  }
  if (!res.ok) {
    const msg = (body as unknown as { message?: string }).message;
    return { ok: false, reason: "error", detail: msg ?? `http ${res.status}` };
  }
  const first = body.results?.[0];
  if (!first || "error" in first) return { ok: false, reason: "not_found" };
  return { ok: true, company: first, creditsCharged: body.billing?.creditsCharged ?? 0 };
}
