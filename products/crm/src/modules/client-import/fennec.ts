import { DECISION_TOPICS, DECISION_TOPIC_LABELS, DOCUMENT_KINDS, DOCUMENT_KIND_LABELS } from "@/modules/client-record/vocabulary";
import type { TopicOption } from "./content-rules";
import type { CompanyRecord } from "./match";

/**
 * Only through `FennecTools`, one tool call at a time, so the importer does exactly what the caller's
 * person could do by hand, audited as theirs.
 */

export interface FennecTools {
  readonly against: string;
  call(name: string, args?: Record<string, unknown>): Promise<unknown>;
}

/** Reads only. `plan` is wrapped in this, so a dry run cannot write by mistake. */
export const READ_TOOLS: ReadonlySet<string> = new Set([
  "describe_instance",
  "list_settings",
  "list_picklists",
  "list_companies",
  "list_deals",
  "list_brands",
  "list_documents",
  "get_document",
  "list_decisions",
  "list_milestones",
]);

class ReadOnlyError extends Error {}

/** Refuses anything that is not a read. */
export function readOnly(tools: FennecTools): FennecTools {
  return {
    against: tools.against,
    call: (name, args) => {
      if (!READ_TOOLS.has(name)) return Promise.reject(new ReadOnlyError(`${name} is not a read: a plan never writes to Fennec.`));
      return tools.call(name, args);
    },
  };
}

/** The JSON in its first text block, or its error in Fennec's own words. */
function resultOf(name: string, result: { content?: unknown; isError?: unknown }): unknown {
  const blocks = Array.isArray(result.content) ? (result.content as Array<{ type?: string; text?: string }>) : [];
  const text = blocks.find((b) => b.type === "text")?.text ?? "";
  if (result.isError) throw new Error(`${name}: ${text || "refused"}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A 25 MB file goes up as one call. */
const CALL_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * The gateway is stateless: a call is one JSON-RPC POST naming the tool `fennec_<tool>`, with no
 * handshake. One probe call says early when the address is not the gateway or the documents module is off.
 */
export async function connectFennec(opts: { url: string; key: string }): Promise<FennecTools & { close(): Promise<void> }> {
  let id = 0;
  const call = async (tool: string, args: Record<string, unknown>): Promise<{ content?: unknown; isError?: unknown }> => {
    const res = await fetch(opts.url, {
      method: "POST",
      headers: { authorization: `Bearer ${opts.key}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: `fennec_${tool}`, arguments: args } }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as { result?: { content?: unknown; isError?: unknown }; error?: { message?: string } } | null;
    if (!res.ok || !body || body.error || !body.result) {
      throw new Error(`${tool}: ${body?.error?.message ?? `the gateway answered ${res.status}`}`);
    }
    return body.result;
  };
  try {
    resultOf("list_documents", await call("list_documents", { limit: 1 }));
  } catch (e) {
    throw new Error(
      `${opts.url} did not answer list_documents (${e instanceof Error ? e.message : String(e)}): it is not the foxden gateway, or this instance has its documents module switched off (Settings, Workspace).`,
    );
  }
  return {
    against: opts.url,
    call: async (name, args = {}) => resultOf(name, await call(name, args)),
    close: async () => {},
  };
}

/**
 * Either the rows `list_companies` returns, or `{ companies: [{ id?, name, website?, aliases?, deals?: [{
 * id, title }] }], brands?: [names] }`. Only reads are answered; nothing is pretended to be on the record.
 */
interface CompanyListFile {
  companies: Array<CompanyRecord & { deals?: Array<{ id: string; title: string }> }>;
  brands: string[];
}

export function parseCompanyList(json: unknown): CompanyListFile {
  const rows = Array.isArray(json) ? json : Array.isArray((json as { companies?: unknown })?.companies) ? (json as { companies: unknown[] }).companies : null;
  if (!rows) throw new Error("A company list is an array of companies, or { companies: [...] }.");
  const companies = rows.map((raw, i) => {
    const r = (raw && typeof raw === "object" && "company" in (raw as object) ? (raw as { company: unknown }).company : raw) as Record<string, unknown>;
    const name = typeof r?.name === "string" ? r.name.trim() : "";
    if (!name) throw new Error(`Company ${i + 1} in the list has no name.`);
    return {
      id: typeof r.id === "string" && r.id ? r.id : `cmp_offline_${i + 1}`,
      name,
      website: typeof r.website === "string" ? r.website : null,
      aliases: Array.isArray(r.aliases) ? r.aliases.filter((a): a is string => typeof a === "string") : [],
      deals: Array.isArray(r.deals) ? (r.deals as Array<{ id: string; title: string }>) : [],
    };
  });
  const brands = Array.isArray((json as { brands?: unknown })?.brands) ? ((json as { brands: unknown[] }).brands.filter((b) => typeof b === "string") as string[]) : [];
  return { companies, brands };
}

export function offlineFennec(list: CompanyListFile, label: string): FennecTools {
  return {
    against: `the company list in ${label} (offline: no instance was contacted)`,
    call: async (name, args = {}) => {
      switch (name) {
        case "list_picklists": {
          // As Fennec ships the two lists (migration 0142 writes these words).
          const options = (keys: readonly string[], labels: ReadonlyMap<string, string>) =>
            keys.map((key, i) => ({ key, label: labels.get(key) ?? key, position: i + 1, active: true }));
          const lists = [
            { list: "document_kind", options: options(DOCUMENT_KINDS, DOCUMENT_KIND_LABELS) },
            { list: "decision_topic", options: options(DECISION_TOPICS, DECISION_TOPIC_LABELS) },
          ];
          return args.list ? lists.filter((l) => l.list === args.list) : lists;
        }
        case "list_companies": {
          const offset = Number(args.offset ?? 0);
          const limit = Number(args.limit ?? 200);
          return list.companies
            .slice(offset, offset + limit)
            .map((c) => ({ company: { id: c.id, name: c.name, website: c.website ?? null }, aliases: c.aliases ?? [], contactCount: 0, openDeals: c.deals?.length ?? 0 }));
        }
        case "list_deals": {
          const rows = list.companies.flatMap((c) => (c.deals ?? []).map((d) => ({ id: d.id, title: d.title, status: "open", companyId: c.id, companyName: c.name })));
          const offset = Number(args.offset ?? 0);
          return { rows: rows.slice(offset, offset + Number(args.limit ?? 50)), total: rows.length };
        }
        case "list_brands":
          return list.brands.map((b, i) => ({ id: `brd_offline_${i + 1}`, name: b }));
        case "list_documents":
          return { rows: [], total: 0 };
        case "list_milestones":
        case "list_decisions":
          return { rows: [] };
        default:
          throw new Error(`${name} is not answered offline.`);
      }
    },
  };
}

export interface InstanceView {
  documentKinds: string[];
  /** With the labels people read: a ruling's free-text topic is matched to either. */
  decisionTopics: TopicOption[];
  /** For an amount in a decision's words. */
  currencies: string[];
  companies: CompanyRecord[];
  brands: string[];
  openDeals: Map<string, Array<{ id: string; title: string }>>;
}

const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];

export async function allRows(tools: FennecTools, name: string, args: Record<string, unknown>, limit = 200): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (let offset = 0; ; offset += limit) {
    const page = (await tools.call(name, { ...args, limit, offset })) as unknown;
    const rows = (Array.isArray(page) ? page : ((page as { rows?: unknown[] })?.rows ?? [])) as Array<Record<string, unknown>>;
    out.push(...rows);
    const total = Array.isArray(page) ? null : Number((page as { total?: unknown })?.total ?? NaN);
    if (rows.length < limit || (total !== null && Number.isFinite(total) && offset + limit >= total)) return out;
  }
}

async function activeOptions(tools: FennecTools, list: "document_kind" | "decision_topic"): Promise<Array<{ key: string; label: string | null }>> {
  const lists = await tools.call("list_picklists", { list }).catch(() => []);
  const options = (Array.isArray(lists) ? lists : []).find((l) => (l as { list?: unknown })?.list === list)?.options;
  return (Array.isArray(options) ? options : [])
    .filter((o: { active?: unknown }) => o && o.active !== false)
    .map((o: { key?: unknown; label?: unknown }) => ({ key: typeof o.key === "string" ? o.key : "", label: typeof o.label === "string" ? o.label : null }))
    .filter((o) => o.key);
}

export async function readInstance(tools: FennecTools): Promise<InstanceView> {
  // As the instance orders and names them; without them, as Fennec ships them.
  const kinds = await activeOptions(tools, "document_kind");
  const topics = await activeOptions(tools, "decision_topic");
  const decisionTopics = topics.length > 0 ? topics : DECISION_TOPICS.map((key) => ({ key, label: DECISION_TOPIC_LABELS.get(key) ?? null }));
  // None where the instance cannot say (offline).
  const settings = await tools.call("list_settings", {}).catch(() => []);
  const currencies = listOf((Array.isArray(settings) ? settings : []).find((s) => (s as { key?: unknown })?.key === "currencies")?.value);

  const companies = (await allRows(tools, "list_companies", {})).map((row) => {
    const c = (row.company ?? row) as Record<string, unknown>;
    const aliases = listOf(row.aliases ?? c.aliases);
    return { id: String(c.id), name: String(c.name ?? ""), website: typeof c.website === "string" ? c.website : null, aliases };
  });

  // Admin only: a member's key plans without the house's own names, and gets at worst an unmatched file.
  const brands = await tools
    .call("list_brands", {})
    .then((rows) => (Array.isArray(rows) ? rows.map((b) => String((b as { name?: unknown; companyName?: unknown }).companyName ?? (b as { name?: unknown }).name ?? "")).filter(Boolean) : []))
    .catch(() => [] as string[]);

  const openDeals = new Map<string, Array<{ id: string; title: string }>>();
  for (const d of await allRows(tools, "list_deals", { status: "open" })) {
    const companyId = typeof d.companyId === "string" ? d.companyId : null;
    if (!companyId) continue;
    openDeals.set(companyId, [...(openDeals.get(companyId) ?? []), { id: String(d.id), title: String(d.title ?? "") }]);
  }

  return {
    documentKinds: kinds.length > 0 ? kinds.map((k) => k.key) : [...DOCUMENT_KINDS],
    decisionTopics: decisionTopics.map((t) => ({ value: t.key, label: t.label })),
    currencies,
    companies,
    brands,
    openDeals,
  };
}

/** By the checksum of every version and by where it came from. */
export interface RecordDocs {
  /** Every version, not only the latest, so a chain imported once is found whole on a re-run. */
  bySha: Map<string, { id: string; title: string; version: number }>;
  bySource: Map<string, { id: string; title: string; version: number; sha256: string | null }>;
}

export async function recordDocs(tools: FennecTools, companyId: string): Promise<RecordDocs> {
  const bySha = new Map<string, { id: string; title: string; version: number }>();
  const bySource = new Map<string, { id: string; title: string; version: number; sha256: string | null }>();
  for (const row of await allRows(tools, "list_documents", { companyId, includeRetired: true })) {
    const latest = row.latestVersion as { sha256?: string; version?: number } | null;
    const id = String(row.id);
    const title = String(row.title ?? "");
    const count = Number(latest?.version ?? 1);
    if (latest?.sha256) bySha.set(latest.sha256, { id, title, version: count });
    for (let version = 1; version < count; version++) {
      const read = (await tools.call("get_document", { id, version, limit: 1 }).catch(() => null)) as { sha256?: unknown } | null;
      if (typeof read?.sha256 === "string" && !bySha.has(read.sha256)) bySha.set(read.sha256, { id, title, version });
    }
    if (typeof row.source === "string" && row.source) bySource.set(row.source, { id, title, version: count, sha256: latest?.sha256 ?? null });
  }
  return { bySha, bySource };
}

/** Null when it has no live `nda_signed` milestone. */
export async function ndaSignedOn(tools: FennecTools, dealId: string): Promise<string | null> {
  const page = await tools.call("list_milestones", { dealId });
  const rows = (Array.isArray(page) ? page : ((page as { rows?: unknown[] })?.rows ?? [])) as Array<Record<string, unknown>>;
  const live = rows.find((r) => r.step === "nda_signed" && !r.voided && !r.voidedAt);
  return live ? String(live.happenedAt ?? "an earlier date") : null;
}
