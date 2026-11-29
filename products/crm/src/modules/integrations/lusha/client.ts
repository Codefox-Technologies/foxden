import { env } from "@/config/env";
import type {
  LushaCandidate,
  LushaCompany,
  LushaCompanyResponse,
  LushaContact,
  LushaEnrichResponse,
  LushaPersonQuery,
  LushaProspectFilters,
  LushaRevealedPerson,
  LushaRevealResponse,
  LushaSearchResponse,
} from "./types";

const ENDPOINT = "https://api.lusha.com/v3/contacts/search-and-enrich";
const COMPANY_ENDPOINT = "https://api.lusha.com/v3/companies/search-and-enrich";
const PROSPECT_SEARCH = "https://api.lusha.com/prospecting/contact/search";
const PROSPECT_ENRICH = "https://api.lusha.com/prospecting/contact/enrich";

const RETRY_DELAY_MS = 500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetch a Lusha endpoint with one retry on a **transient 5xx** (the server errored
 * before completing, so no reveal happened — safe to retry even for credit-spending
 * calls). `retryNetworkErrors` also retries a bare network throw, which is safe
 * ONLY for free calls: on a paid reveal a dropped connection may have already
 * charged, so those must not retry a throw. 4xx and 429 are never retried (a rate
 * limit is surfaced, not hammered). Returns the Response, or a `{networkError}`
 * marker once the (one) retry is spent. Never throws.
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
      // A deadline, because a socket that accepts and never answers had none:
      // undici gives up after 300s, and every caller here is either a page
      // render or a worker slot. The abort surfaces as a caught TypeError, so it
      // takes the same `{ networkError }` path a refused connection does — and
      // gets the same single retry, which is right for a hang.
      const res = await fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(LUSHA_TIMEOUT_MS),
      });
      if (res.status >= 500 && res.status <= 599 && attempt === 0) {
        await sleep(delay);
        continue; // one retry on a transient server error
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

type LushaEnrichOutcome =
  | { ok: true; contact: LushaContact; creditsCharged: number; status?: string; statusReason?: string }
  | { ok: false; reason: LushaFailReason; detail?: string };

/**
 * Enrich one person from Lusha's database. `search-and-enrich` auto-reveals
 * emails + phones, so a hit charges credits (email 1 + phone 5 + company 1 ≈ 7).
 * A miss (`{error:…}` result) charges nothing. Never throws — network/parse
 * failures degrade to `{ ok:false }` so the caller (a click) shows a message.
 *
 * Data Waterfall runs on this endpoint by itself whenever it is on for the
 * account, and the request takes no `waterfallEnabled` flag (Lusha's
 * search-and-enrich reference, read): the per-call opt-out exists
 * only on `/v3/contacts/enrich`. A waterfall match costs 8 credits a phone and
 * 2 an email. The outcome carries the waterfall `status` and each data point
 * keeps its `dataSource`, which `source.ts` reads.
 */
export async function enrichPerson(query: LushaPersonQuery): Promise<LushaEnrichOutcome> {
  const apiKey = env().LUSHA_API_KEY;
  if (!apiKey) return { ok: false, reason: "not_configured" };

  // Paid reveal: retry a 5xx (pre-charge) but not a network throw (may have charged).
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
  | { ok: false; reason: LushaFailReason; detail?: string };

interface LushaRevealedContact {
  contactId: string;
  contact: LushaContact | null; // null when the reveal failed for this id
}

type LushaRevealOutcome =
  | { ok: true; revealed: LushaRevealedContact[]; creditsCharged: number }
  | { ok: false; reason: LushaFailReason; detail?: string };

/** Auth/rate-limit HTTP statuses → a Lusha failure reason (shared by the calls). */
function statusReason(status: number): LushaFailReason | null {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limited";
  return null;
}

/**
 * Search Lusha's database by ICP filters. Returns masked candidates (name/title/
 * company only — no email or phone) plus a `requestId` that ties the follow-up
 * reveal. Charges a small per-page search fee. Never throws.
 */
export async function searchProspects(
  filters: LushaProspectFilters,
  page = 0,
  size = 40,
): Promise<LushaSearchOutcome> {
  const apiKey = env().LUSHA_API_KEY;
  if (!apiKey) return { ok: false, reason: "not_configured" };

  const contactsInclude: Record<string, unknown> = {};
  if (filters.jobTitles?.length) contactsInclude.jobTitles = filters.jobTitles;
  if (filters.seniority?.length) contactsInclude.seniority = filters.seniority;
  if (filters.departments?.length) contactsInclude.departments = filters.departments;
  if (filters.locations?.length)
    contactsInclude.locations = filters.locations.map((country) => ({ country }));

  const companiesInclude: Record<string, unknown> = {};
  if (filters.industries?.length) companiesInclude.industriesLabels = filters.industries;
  if (filters.companySizes?.length) companiesInclude.sizes = filters.companySizes;
  if (filters.companyDomains?.length) companiesInclude.domains = filters.companyDomains;

  const filterBody: Record<string, unknown> = {};
  if (Object.keys(contactsInclude).length) filterBody.contacts = { include: contactsInclude };
  if (Object.keys(companiesInclude).length) filterBody.companies = { include: companiesInclude };
  if (!Object.keys(filterBody).length) return { ok: false, reason: "error", detail: "no filters" };

  // Free discovery: retry both a 5xx and a network throw.
  const r = await lushaFetch(
    PROSPECT_SEARCH,
    {
      method: "POST",
      headers: { api_key: apiKey, "content-type": "application/json" },
      // size is clamped to Lusha's 10–50 window; page tops out at 1000.
      body: JSON.stringify({
        filters: filterBody,
        pages: { page: Math.min(1000, Math.max(0, page)), size: Math.min(50, Math.max(10, size)) },
      }),
      cache: "no-store",
    },
    { retryNetworkErrors: true },
  );
  if ("networkError" in r) return { ok: false, reason: "error", detail: r.networkError };
  const res = r;
  const reason = statusReason(res.status);
  if (reason) return { ok: false, reason };

  let json: LushaSearchResponse;
  try {
    json = (await res.json()) as LushaSearchResponse;
  } catch {
    return { ok: false, reason: "error", detail: `bad response (${res.status})` };
  }
  if (!res.ok) {
    const msg = (json as unknown as { message?: string }).message;
    return { ok: false, reason: "error", detail: msg ?? `http ${res.status}` };
  }
  return {
    ok: true,
    requestId: json.requestId,
    total: json.totalResults ?? 0,
    page: json.currentPage ?? page,
    candidates: json.data ?? [],
    creditsCharged: json.billing?.creditsCharged ?? 0,
  };
}

/**
 * Adapt a prospecting-reveal person to the `LushaContact` shape the fill-blanks
 * mapper consumes: `emailAddresses`→emails, `phoneNumbers`→phones, string
 * `jobTitle`→`{title}`, `companyName`/`company`→company.
 */
export function normalizeRevealed(p: LushaRevealedPerson): LushaContact {
  return {
    firstName: p.firstName,
    lastName: p.lastName,
    fullName: p.fullName,
    jobTitle: p.jobTitle ? { title: p.jobTitle } : null,
    company:
      p.companyName || p.company
        ? {
            name: p.companyName,
            domain: p.company?.fqdn?.replace(/^www\./, ""),
            industry: p.company?.mainIndustry,
          }
        : null,
    location: p.location ?? null,
    socialLinks: p.socialLinks ?? null,
    emails: (p.emailAddresses ?? []).map((e) => ({
      email: e.email,
      type: e.emailType,
      confidence: e.emailConfidence,
      ...(e.dataSource ? { dataSource: e.dataSource } : {}),
    })),
    phones: (p.phoneNumbers ?? []).map((ph) => ({
      number: ph.number,
      type: ph.phoneType,
      doNotCall: ph.doNotCall,
      ...(ph.dataSource ? { dataSource: ph.dataSource } : {}),
    })),
  };
}

/**
 * Reveal (enrich) the selected candidates from a prior search. Spends the
 * per-datapoint credits. Returns a normalized `LushaContact` per id (null when
 * that id failed to reveal) plus the total credits charged. Never throws.
 *
 * This is the older prospecting API. Lusha's current reference
 * no longer documents it, and names Data Waterfall only on the v3 enrich
 * endpoints, so whether the waterfall reaches this call is not known, and its
 * response marks no data point's source. No flag is sent.
 */
export async function revealProspects(
  requestId: string,
  contactIds: string[],
): Promise<LushaRevealOutcome> {
  const apiKey = env().LUSHA_API_KEY;
  if (!apiKey) return { ok: false, reason: "not_configured" };
  if (!contactIds.length) return { ok: true, revealed: [], creditsCharged: 0 };

  // Paid reveal: retry a 5xx (pre-charge) but not a network throw (may have charged).
  const r = await lushaFetch(PROSPECT_ENRICH, {
    method: "POST",
    headers: { api_key: apiKey, "content-type": "application/json" },
    body: JSON.stringify({ requestId, contactIds }),
    cache: "no-store",
  });
  if ("networkError" in r) return { ok: false, reason: "error", detail: r.networkError };
  const res = r;
  const reason = statusReason(res.status);
  if (reason) return { ok: false, reason };

  let json: LushaRevealResponse;
  try {
    json = (await res.json()) as LushaRevealResponse;
  } catch {
    return { ok: false, reason: "error", detail: `bad response (${res.status})` };
  }
  if (!res.ok) {
    const msg = (json as unknown as { message?: string }).message;
    return { ok: false, reason: "error", detail: msg ?? `http ${res.status}` };
  }
  const revealed: LushaRevealedContact[] = (json.contacts ?? []).map((c) => ({
    contactId: c.id,
    contact: c.isSuccess && c.data ? normalizeRevealed(c.data) : null,
  }));
  return { ok: true, revealed, creditsCharged: json.creditsCharged ?? 0 };
}

const USAGE_ENDPOINT = "https://api.lusha.com/account/usage";

export interface LushaUsage {
  total: number;
  used: number;
  remaining: number;
}

/**
 * The account's credit balance (`GET /account/usage`). Read-only, no credit cost.
 * Returns null when Lusha isn't configured or the call fails (the meter just hides
 * rather than erroring the page). Rate-limited by Lusha to ~5 req/min.
 */
export async function getAccountUsage(): Promise<LushaUsage | null> {
  const apiKey = env().LUSHA_API_KEY;
  if (!apiKey) return null;
  try {
    // Free read: retry a 5xx and a network throw.
    const r = await lushaFetch(USAGE_ENDPOINT, { headers: { api_key: apiKey }, cache: "no-store" }, {
      retryNetworkErrors: true,
    });
    if ("networkError" in r || !r.ok) return null;
    const body = (await r.json()) as {
      usage?: { credits?: { total?: number; used?: number; remaining?: number } };
    };
    const c = body.usage?.credits;
    if (!c) return null;
    return { total: c.total ?? 0, used: c.used ?? 0, remaining: c.remaining ?? 0 };
  } catch {
    return null;
  }
}

export type LushaCompanyQuery = { domain: string } | { name: string };

type LushaCompanyOutcome =
  | { ok: true; company: LushaCompany; creditsCharged: number }
  | { ok: false; reason: LushaFailReason; detail?: string };

/**
 * Enrich one company from Lusha by domain (preferred) or name. Charges credits on
 * a hit (~1–2). Paid call: retries a 5xx but not a network throw. Never throws.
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
