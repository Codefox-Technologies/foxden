import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { instanceSettings, outreachRules } from "@/lib/db/schema";
import { openBox, sealBox } from "@/lib/links/secrets";
import type { Via } from "@/lib/outward/hold";
import { CH_COPY } from "./words";

/**
 * The company's own key is sealed to the instance row and never in a tool's answer. At most the register's published
 * 600 requests in five minutes. A limited company, a plc or an LLP is corporate for the GB rule.
 */

const BOX = "growth/companies-house/v1";
const API = "https://api.company-information.service.gov.uk";
const WINDOW_MS = 5 * 60_000;
const PER_WINDOW = 600;

const CORPORATE = new Set(["ltd", "plc", "llp", "private-unlimited", "private-limited-guarant-nsc", "private-limited-guarant-nsc-limited-exemption", "private-limited-shares-section-30-exemption", "old-public-company", "royal-charter", "registered-society-non-jurisdictional", "scottish-partnership", "uk-establishment"]);

export interface UkCompany {
  number: string;
  name: string;
  type: string;
  status: string;
  corporate: boolean;
}

type Fetch = typeof fetch;

/** Null when none is set or its box no longer opens. */
async function keyOf(dbx: DbOrTx): Promise<string | null> {
  const [row] = await dbx.select({ sealed: instanceSettings.companiesHouseKeySealed }).from(instanceSettings).where(eq(instanceSettings.id, "default"));
  return row?.sealed ? openBox(row.sealed, { salt: BOX, aad: "default" }) : null;
}

/** Never shows it. */
export async function companiesHouseKeySet(dbx: DbOrTx): Promise<boolean> {
  return (await keyOf(dbx)) !== null;
}

export async function companiesHouseDrawn(dbx: DbOrTx): Promise<boolean> {
  const [gb] = await dbx.select({ region: outreachRules.region }).from(outreachRules).where(eq(outreachRules.region, "GB"));
  return Boolean(gb) && (await keyOf(dbx)) !== null;
}

/** A manager, on the screen only: a key never passes through a tool. */
export async function setCompaniesHouseKey(db: Db, by: User, via: Via, key: string | null): Promise<Refused | { set: boolean }> {
  if (via !== "screen") return { error: CH_COPY.keyByTool };
  if (!canManage(by)) return { error: CH_COPY.manage };
  const value = key?.trim() || null;
  if (value && !/^[A-Za-z0-9-]{20,80}$/.test(value)) return { error: CH_COPY.keyShape };
  await db
    .update(instanceSettings)
    .set({ companiesHouseKeySealed: value ? sealBox(value, { salt: BOX, aad: "default" }) : null, updatedAt: new Date() })
    .where(eq(instanceSettings.id, "default"));
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: value ? "outreach.companies_house_key_set" : "outreach.companies_house_key_removed", targetType: "setting", targetId: "companies_house", meta: {} });
  return { set: Boolean(value) };
}

const asked: number[] = [];
function mayAsk(now: number): boolean {
  while (asked.length && now - asked[0]! >= WINDOW_MS) asked.shift();
  if (asked.length >= PER_WINDOW) return false;
  asked.push(now);
  return true;
}

const NUMBER = /^(?:\d{8}|[A-Z]{2}\d{6})$/;

/** Every failure is a sentence. */
export async function checkUkCompany(dbx: DbOrTx, query: string, opts: { fetch?: Fetch; now?: Date } = {}): Promise<Refused | UkCompany> {
  const key = await keyOf(dbx);
  if (!key) return { error: CH_COPY.noKey };
  const q = query.trim();
  if (q.length < 2 || q.length > 160) return { error: CH_COPY.query };
  if (!mayAsk((opts.now ?? new Date()).getTime())) return { error: CH_COPY.busy };
  const byNumber = NUMBER.test(q.toUpperCase());
  const url = byNumber ? `${API}/company/${encodeURIComponent(q.toUpperCase())}` : `${API}/search/companies?q=${encodeURIComponent(q)}&items_per_page=1`;
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(url, { headers: { authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}` }, signal: AbortSignal.timeout(8_000) });
  } catch {
    return { error: CH_COPY.unreachable };
  }
  if (res.status === 429) return { error: CH_COPY.busy };
  if (res.status === 401) return { error: CH_COPY.keyRefused };
  if (res.status === 404) return { error: CH_COPY.notFound(q) };
  if (!res.ok) return { error: CH_COPY.unreachable };
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const item = byNumber ? body : ((body?.items as Record<string, unknown>[] | undefined)?.[0] ?? null);
  if (!item) return { error: CH_COPY.notFound(q) };
  const number = String(item.company_number ?? "");
  const name = String(item.company_name ?? item.title ?? "");
  const type = String(item.type ?? item.company_type ?? "");
  const status = String(item.company_status ?? "");
  if (!number || !name) return { error: CH_COPY.notFound(q) };
  return { number, name, type, status, corporate: CORPORATE.has(type) && status !== "dissolved" };
}

export const companiesHouseEvidence = (c: UkCompany, by: string | null, at: Date = new Date()) => ({
  kind: "companies_house" as const,
  ref: c.number,
  at: at.toISOString(),
  by,
});
