import { sql } from "drizzle-orm";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";

/**
 * What it may name is decided by the CALLER: it formats only the fields it is handed (the reader's visible
 * ones), and names a person only from the `people` map. A person missing from it reads as "Someone", never
 * an id.
 */

export interface ShownPerson { name: string; agent: boolean }
export interface ShownValue {
  key: string;
  name: string;
  type: string;
  /** The value as words in the workspace's format ("£16.50", "High"); "" when empty. */
  text: string;
  /** A person or people field: each as a name. */
  people?: ShownPerson[];
  /** A status or a dropdown: each label with its palette colour, for a chip. */
  chips?: Array<{ label: string; colour: string }>;
}

export interface ShownContext {
  /** The workspace's locale (`workspace.locale`, en-GB by default) and timezone (for a date and time). */
  locale: string;
  timeZone: string;
  people: ReadonlyMap<Id, ShownPerson>;
  teams: ReadonlyMap<Id, string>;
  /** The snapshot's own files (a file field holds their ids). */
  files: ReadonlyArray<{ id: Id; name: string }>;
}

export const SOMEONE = "Someone";

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);

function formatDay(iso: string, locale: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00Z`) : new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
}
function formatMoment(iso: string, locale: string, timeZone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone }).format(d);
}
/** Integer minor units of `currency`, in the locale's money format. */
export function formatMoney(minor: number, currency: string, locale: string): string {
  try {
    const f = new Intl.NumberFormat(locale, { style: "currency", currency });
    return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
  } catch {
    return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
  }
}
const formatNumber = (n: number, locale: string, max = 6) => new Intl.NumberFormat(locale, { maximumFractionDigits: max }).format(n);
/** A duration field holds minutes. */
function formatMinutes(m: number): string {
  const n = Math.max(0, Math.round(m));
  if (n < 60) return `${n} min`;
  return `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ""}`;
}

export function shownValue(defs: ObjectTypeDef, f: FieldDef, v: unknown, ctx: ShownContext): ShownValue {
  const base = { key: f.key, name: f.name, type: f.type };
  if (f.type === "checkbox") return { ...base, text: v === true ? "Yes" : "No" };
  if (isEmpty(v)) return { ...base, text: "" };
  switch (f.type) {
    case "status": {
      const stages = defs.stages.get(f.id) ?? [];
      const chips = list(v).map((k) => stages.find((s) => s.key === k || s.id === k)).filter((s) => !!s).map((s) => ({ label: s!.label, colour: s!.colour }));
      return { ...base, text: chips.map((c) => c.label).join(", "), chips };
    }
    case "select": case "multi_select": case "tags": {
      const chips = list(v).map((id) => f.options.choices?.find((c) => c.id === id || c.label === id)).filter((c) => !!c).map((c) => ({ label: c!.label, colour: c!.colour ?? "grey" }));
      return { ...base, text: chips.map((c) => c.label).join(", "), chips };
    }
    case "person": case "people": {
      const people = list(v).filter((x): x is string => typeof x === "string").map((id) => ctx.people.get(id) ?? { name: SOMEONE, agent: false });
      return { ...base, text: people.map((p) => p.name).join(", "), people };
    }
    case "team": return { ...base, text: list(v).map((id) => ctx.teams.get(String(id)) ?? "A team").join(", ") };
    case "currency": return { ...base, text: typeof v === "number" ? formatMoney(v, f.options.currency ?? "GBP", ctx.locale) : String(v) };
    case "number": return { ...base, text: typeof v === "number" ? formatNumber(v, ctx.locale, f.options.decimals ?? 6) : String(v) };
    case "percent": return { ...base, text: typeof v === "number" ? `${formatNumber(v, ctx.locale, f.options.decimals ?? 2)}%` : String(v) };
    case "duration": return { ...base, text: typeof v === "number" ? formatMinutes(v) : String(v) };
    case "rating": return { ...base, text: typeof v === "number" ? `${v} of ${f.options.max ?? 5}` : String(v) };
    case "date": return { ...base, text: typeof v === "string" ? formatDay(v, ctx.locale) : "" };
    case "datetime": return { ...base, text: typeof v === "string" ? formatMoment(v, ctx.locale, ctx.timeZone) : "" };
    case "date_range": {
      const r = v as { start?: string; end?: string };
      return { ...base, text: r?.start ? `${formatDay(r.start, ctx.locale)}${r.end ? ` – ${formatDay(r.end, ctx.locale)}` : ""}` : "" };
    }
    case "file": return { ...base, text: list(v).map((id) => ctx.files.find((x) => x.id === id)?.name).filter(Boolean).join(", ") };
    case "location": {
      const l = v as { address?: string | null; label?: string | null; lat?: number; lng?: number };
      return { ...base, text: l?.address ?? l?.label ?? (typeof l?.lat === "number" ? `${l.lat}, ${l.lng}` : "") };
    }
    case "signature": return { ...base, text: "Signed" };
    default:
      // An object never prints as JSON, and an id never prints at all.
      if (typeof v === "string") return { ...base, text: isUuid(v) ? "" : v };
      if (typeof v === "number" || typeof v === "boolean") return { ...base, text: String(v) };
      return { ...base, text: "" };
  }
}

export function shownSnapshot(defs: ObjectTypeDef, fields: Readonly<Record<string, unknown>>, ctx: ShownContext): ShownValue[] {
  const out: ShownValue[] = [];
  for (const f of defs.fields) {
    if (!(f.key in fields)) continue;
    out.push(shownValue(defs, f, fields[f.key], ctx));
  }
  return out;
}

/**
 * The caller passes the reader's visible fields.
 * "directory": the workspace's active members, guests and agents, as the record card names a person
 * "workspace": any person of the workspace by id, as the portal's projection names people
 * Never an email.
 */
export async function snapshotContext(
  tx: Tx, workspaceId: Id, defs: ObjectTypeDef, fields: Readonly<Record<string, unknown>>,
  files: ReadonlyArray<{ id: Id; name: string }>, people: "directory" | "workspace",
): Promise<ShownContext> {
  const want = { p: new Set<string>(), t: new Set<string>() };
  for (const f of defs.fields) {
    if (!(f.key in fields)) continue;
    const into = f.type === "person" || f.type === "people" ? want.p : f.type === "team" ? want.t : null;
    if (into) for (const x of list(fields[f.key])) if (typeof x === "string" && isUuid(x)) into.add(x.toLowerCase());
  }
  const arr = (s: Set<string>) => `{${[...s].join(",")}}`;
  const ws = await rows<{ locale: string; timezone: string }>(tx, sql`SELECT locale, timezone FROM workspace WHERE id = ${workspaceId}`);
  const named = want.p.size ? await rows<{ id: Id; name: string; kind: string }>(tx, people === "directory"
    ? sql`SELECT id, name, kind FROM principal WHERE workspace_id = ${workspaceId} AND id = ANY(${arr(want.p)}::uuid[])
            AND deactivated_at IS NULL AND kind IN ('member', 'guest', 'agent')`
    : sql`SELECT id, name, kind FROM principal WHERE workspace_id = ${workspaceId} AND id = ANY(${arr(want.p)}::uuid[])`) : [];
  const teams = want.t.size ? await rows<{ id: Id; name: string }>(tx, sql`
    SELECT id, name FROM team WHERE workspace_id = ${workspaceId} AND id = ANY(${arr(want.t)}::uuid[]) AND archived_at IS NULL`) : [];
  return {
    locale: ws[0]?.locale ?? "en-GB", timeZone: ws[0]?.timezone ?? "Europe/London",
    people: new Map(named.map((p) => [p.id, { name: p.name, agent: p.kind === "agent" }])),
    teams: new Map(teams.map((t) => [t.id, t.name])),
    files,
  };
}
