import { createHmac, timingSafeEqual } from "node:crypto";
import { formatNumber } from "@/components/fields/format";
import { formatTimeOfDay } from "@/lib/core/fields/time-of-day";
import { COLOUR_NAMES, type ChipColour } from "@/lib/core/fields/colours";
import { countryName } from "@/lib/core/fields/countries";
import { sql } from "drizzle-orm";
import { verifyPassword, verifyUserPassword } from "@codefox/shared/auth/password.ts";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import { loadAccessScope } from "@/lib/access/boards";
import { env } from "@/lib/config/env";
import { loadTypeDefs } from "@/lib/core/defs";
import { groupCounts, listRecords } from "@/lib/core/query/list";
import type { Condition, SortSpec } from "@/lib/core/query/ast";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { ViewKind } from "@/lib/core/views/types";
import { one, rows, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { hashToken, TOKEN_RE } from "./links";
import { publicColumns, type PublicColumns } from "./policy";
import { linkState, loadLinkRow, publicActor, type LinkRow } from "./scope";
import { aiBlankOnClientSurfaces } from "@/lib/ai/client-surfaces";

/**
 * Every read is `listRecords` / `groupCounts` as the public reader (./scope.ts). The PROJECTION then keeps
 * only the view's visible plain and computed columns: no links, files, comments, history, emails of people
 * or record ids beyond the number.
 * Unknown, revoked, expired, switched-off, paused and unauthorised links all answer the same
 * `unavailable`, and every request naming a real link is logged.
 * Wrong passwords also count on the link row (10 → locked 15 minutes), which no number of IPs gets round.
 */

/**
 * The 60 s auto-refresh is logged once per (link, address, request) per window; a document load and every
 * other outcome are always logged.
 */
export const REFRESH_LOG_MS = 15 * 60_000;
const REPEATABLE: ReadonlySet<string> = new Set(["view", "embed", "search", "card"]);

export const PUBLIC_LIMITS = {
  perIp: { max: 120, windowMs: 60_000 },
  perLink: { max: 600, windowMs: 60_000 },
  passwordPerIp: { max: 10, windowMs: 15 * 60_000 },
} as const;
export const MAX_PASSWORD_FAILURES = 10;
export const PASSWORD_LOCK_MS = 15 * 60_000;
export const UNLOCK_TTL_MS = 12 * 60 * 60_000;
const PAGE = 50;
const KANBAN_PAGE = 25;

export type Outcome = "view" | "card" | "search" | "embed" | "csv" | "password_ok" | "password_wrong" | "password_locked"
  | "password_needed" | "paused" | "rate_limited" | "unavailable";

/** `inApp`: an in-page request (Next's `RSC` header), as opposed to a document load. */
export interface Visitor { ip?: string; userAgent?: string; unlock?: string | null; inApp?: boolean }

/** A cell as the visitor sees it: already resolved to display text and an optional colour. */
export type PublicCell =
  | { kind: "text"; text: string }
  | { kind: "chips"; chips: Array<{ label: string; colour: string | null }> }
  | { kind: "check"; on: boolean }
  | { kind: "blank" };

export interface PublicColumn { key: string; name: string; numeric: boolean }
/** `ref` opens the row's card: its number, only when the view shows the ID column. */
export interface PublicRow { ref: number | null; cells: PublicCell[] }

export interface PublicPage {
  status: "ok";
  viewName: string;
  boardName: string;
  kind: ViewKind;
  columns: PublicColumn[];
  /** In the view's order; a grouped table carries a group label per row. */
  rows: PublicRow[];
  groupLabels: Array<string | null>;
  /** Sealed, so opening a card keeps the visitor on this page. */
  cursor?: string;
  nextCursor: string | null;
  /** Kanban: one column per stage. */
  lanes: Array<{ label: string; colour: string | null; count: number; rows: PublicRow[] }>;
  card: PublicRow | null;
  search: { allowed: boolean; q: string };
  embed: boolean;
  allowCsv?: boolean;
  csvTooLarge?: boolean;
  /** Never drawn. */
  workspaceId: string;
}

export type PublicResult = PublicPage | { status: "unavailable" } | { status: "password"; wrong?: boolean; locked?: boolean } | { status: "rate_limited" };

/** Path-scoped to the link too. */
export const unlockCookieName = "sx_pl";

function unlockMac(link: Pick<LinkRow, "id" | "password_version">, exp: number): string {
  return createHmac("sha256", env().APP_SECRET).update(`public-link-unlock\0${link.id}\0${link.password_version}\0${exp}`).digest("base64url");
}

export function makeUnlock(link: Pick<LinkRow, "id" | "password_version">, now = Date.now()): string {
  const exp = now + UNLOCK_TTL_MS;
  return `${exp}.${unlockMac(link, exp)}`;
}

function unlockValid(link: Pick<LinkRow, "id" | "password_version">, value: string | null | undefined, now = Date.now()): boolean {
  if (!value) return false;
  const [e, mac] = value.split(".");
  const exp = Number(e);
  if (!Number.isFinite(exp) || exp <= now || !mac) return false;
  const want = Buffer.from(unlockMac(link, exp));
  const got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got);
}

/**
 * A list cursor is SIGNED, not encrypted: it carries the last row's sort keys in clear. A public view may
 * sort by a column it hides, so the visitor only gets the cursor sealed; anything that doesn't open is the
 * first page.
 */
const cursorBox = createSecretbox({ secret: () => env().APP_SECRET, salt: "work.public_link.cursor.v1" });
export const sealCursor = (c: string): string => Buffer.from(cursorBox.encryptSecret(c), "utf8").toString("base64url");
function openSealedCursor(s: string | null | undefined): string | null {
  if (!s || s.length > 8000) return null;
  try { return cursorBox.decryptSecret(Buffer.from(s, "base64url").toString("utf8")); } catch { return null; }
}

export async function logAccess(link: Pick<LinkRow, "id" | "workspace_id">, outcome: Outcome, v: Visitor, recordNumber?: number): Promise<void> {
  await withCommandTx((tx) => tx.execute(sql`
    INSERT INTO public_link_access (workspace_id, link_id, outcome, record_number, ip, user_agent)
    VALUES (${link.workspace_id}, ${link.id}, ${outcome}, ${recordNumber ?? null}, ${v.ip?.slice(0, 64) ?? null}, ${v.userAgent?.slice(0, 300) ?? null})`));
}

async function findLink(tx: Tx, token: string): Promise<LinkRow | null> {
  // Every well-formed token then costs one indexed lookup of its hash, found or not.
  if (!TOKEN_RE.test(token)) return null;
  return loadLinkRow(tx, { tokenHash: hashToken(token) });
}

const ATTR_NAMES = { number: "ID", title: "Name", created_at: "Created", updated_at: "Updated" } as const;
const NUMERIC = new Set(["number", "currency", "percent", "duration", "rating"]);

function fmtDate(d: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
}
function fmtDateTime(d: string, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: tz }).format(new Date(d));
}
function fmtNumber(n: number, max = 2): string {
  return n.toLocaleString("en-GB", { maximumFractionDigits: max });
}
/** In the currency's own minor units (yen has none, dinar three). */
function fmtMoney(minor: number, currency: string): string {
  try {
    const f = new Intl.NumberFormat("en-GB", { style: "currency", currency });
    return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
  } catch { return fmtNumber(minor / 100); }
}

interface Names { people: Map<Id, string>; teams: Map<Id, string>; timezone: string }

function cellOf(defs: ObjectTypeDef, f: FieldDef, value: unknown, names: Names): PublicCell {
  if (f.type === "checkbox") return { kind: "check", on: value === true };
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return { kind: "blank" };
  const text = (t: string): PublicCell => ({ kind: "text", text: t });
  if (f.type === "formula" || f.type === "lookup" || f.type === "rollup" || f.type === "ai") {
    switch (f.options.resultType) {
      // An AI column's text stays text, never a link.
      case "label": { const c = f.options.choices?.find((x) => x.id === value); return c ? { kind: "chips", chips: [{ label: c.label, colour: c.colour ?? null }] } : { kind: "blank" }; }
      case "person": return text(names.people.get(value as Id) ?? "Someone");
      case "number": return typeof value === "number" ? text(f.options.agg === "progress" ? `${value}%` : formatNumber(f, value)) : { kind: "blank" };
      case "currency": return typeof value === "number" ? text(fmtMoney(value, f.options.currency ?? "GBP")) : { kind: "blank" };
      case "date": return text(fmtDate(String(value)));
      case "datetime": return text(fmtDateTime(String(value), names.timezone));
      case "checkbox": return { kind: "check", on: value === true };
      default: return text(String(value));
    }
  }
  const choice = (id: unknown) => f.options.choices?.find((c) => c.id === id);
  switch (f.type) {
    case "status": {
      const s = defs.stages.get(f.id)?.find((x) => x.key === value);
      return s ? { kind: "chips", chips: [{ label: s.label, colour: s.colour ?? null }] } : { kind: "blank" };
    }
    case "select": { const c = choice(value); return c ? { kind: "chips", chips: [{ label: c.label, colour: c.colour ?? null }] } : { kind: "blank" }; }
    case "multi_select": case "tags":
      return { kind: "chips", chips: (value as unknown[]).flatMap((id) => { const c = choice(id); return c ? [{ label: c.label, colour: c.colour ?? null }] : []; }) };
    // Never an email, never an id.
    case "person": return text(names.people.get(value as Id) ?? "Someone");
    case "people": return text((value as Id[]).map((id) => names.people.get(id) ?? "Someone").join(", "));
    case "team": return text(names.teams.get(value as Id) ?? "A team");
    case "date": return text(fmtDate(String(value)));
    case "datetime": return text(fmtDateTime(String(value), names.timezone));
    case "date_range": { const r = value as { start: string; end: string }; return text(`${fmtDate(r.start)} – ${fmtDate(r.end)}`); }
    case "currency": return text(fmtMoney(value as number, f.options.currency ?? "GBP"));
    case "percent": return text(`${fmtNumber(value as number)}%`);
    case "time": return text(formatTimeOfDay(String(value), f.options.clock));
    case "vote": return text(String((value as Id[]).length));
    case "country": return text(countryName(String(value)));
    case "colour": return text(COLOUR_NAMES[value as ChipColour]);
    case "number": return text(formatNumber(f, Number(value), 6));
    case "duration": { const m = value as number; return text(m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim() : `${m} min`); }
    case "rating": return text("★".repeat(Math.max(0, Math.min(10, value as number))));
    case "location": { const l = value as { address?: string | null; lat: number; lng: number }; return text(l.address ?? `${l.lat}, ${l.lng}`); }
    // Email, phone and url too: shown as text, never as a link out.
    default: return typeof value === "string" ? text(value) : { kind: "blank" };
  }
}

function project(defs: ObjectTypeDef, cols: PublicColumns, r: RecordRow, names: Names): PublicRow {
  const cells: PublicCell[] = cols.order.map((c) => {
    if ("attr" in c) {
      switch (c.attr) {
        case "number": return { kind: "text", text: r.displayId };
        case "title": return { kind: "text", text: r.title };
        case "created_at": return { kind: "text", text: fmtDateTime(r.createdAt.toISOString(), names.timezone) };
        case "updated_at": return { kind: "text", text: fmtDateTime(r.updatedAt.toISOString(), names.timezone) };
      }
    }
    return cellOf(defs, c.field, r.values[c.field.key], names);
  });
  // The number is how a visitor opens a card, so a view that hides its IDs has no cards.
  return { ref: cols.order.some((c) => "attr" in c && c.attr === "number") ? r.number : null, cells };
}

async function namesFor(tx: Tx, workspaceId: Id, cols: PublicColumns, recs: RecordRow[]): Promise<Names> {
  const people = new Set<Id>();
  const teams = new Set<Id>();
  for (const r of recs) for (const f of cols.fields) {
    const v = r.values[f.key];
    if ((f.type === "person" || (f.type === "ai" && f.options.resultType === "person")) && typeof v === "string") people.add(v);
    if (f.type === "people" && Array.isArray(v)) for (const x of v) if (typeof x === "string") people.add(x);
    if (f.type === "team" && typeof v === "string") teams.add(v);
  }
  const arr = (xs: Set<Id>) => sql`ARRAY[${sql.join([...xs].map((x) => sql`${x}`), sql`, `)}]::uuid[]`;
  const p = people.size ? await rows<{ id: Id; name: string }>(tx, sql`SELECT id, name FROM principal WHERE workspace_id = ${workspaceId} AND id = ANY(${arr(people)})`) : [];
  const t = teams.size ? await rows<{ id: Id; name: string }>(tx, sql`SELECT id, name FROM team WHERE workspace_id = ${workspaceId} AND id = ANY(${arr(teams)})`) : [];
  const tz = (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${workspaceId}`))?.timezone ?? "Europe/London";
  return { people: new Map(p.map((x) => [x.id, x.name])), teams: new Map(t.map((x) => [x.id, x.name])), timezone: tz };
}

export interface PublicQuery { csv?: boolean; q?: string; cursor?: string | null; record?: number | null; embed?: boolean }

/**
 * `unlock` is the link's unlock cookie. Never throws for a visitor's input: a bad cursor or record number
 * answers like an empty page.
 */
export async function openPublicLink(token: string, query: PublicQuery, v: Visitor): Promise<PublicResult> {
  if (!rateLimit("sechura.public.ip", v.ip ?? "unknown", PUBLIC_LIMITS.perIp)) return { status: "rate_limited" };
  const found = await withReadSnapshot((tx) => findLink(tx, token));
  if (!found) return { status: "unavailable" };
  if (!rateLimit("sechura.public.link", found.id, PUBLIC_LIMITS.perLink)) {
    // One row per link per minute while over its limit: otherwise the request rate would decide how fast the
    // append-only log grows.
    if (rateLimit("sechura.public.limit_logged", found.id, { max: 1, windowMs: 60_000 })) await logAccess(found, "rate_limited", v);
    return { status: "rate_limited" };
  }
  const res = await withReadSnapshot(async (tx): Promise<{ out: PublicResult; outcome: Outcome }> => {
    const link = (await loadLinkRow(tx, { id: found.id }))!;
    const { state } = await linkState(tx, link);
    if (state !== "live") return { out: { status: "unavailable" }, outcome: state === "paused" ? "paused" : "unavailable" };
    if (query.csv && !link.allow_csv) return { out: { status: "unavailable" }, outcome: "unavailable" };
    if (query.embed && !link.embed_any && !link.embed_origins.length) return { out: { status: "unavailable" }, outcome: "unavailable" };
    if (link.password_hash && !unlockValid(link, v.unlock)) return { out: { status: "password" }, outcome: "password_needed" };
    const actor = publicActor(link);
    const scope = await loadAccessScope(tx, actor);
    if (!scope.public) return { out: { status: "unavailable" }, outcome: "unavailable" };
    const board = scope.boards.get(scope.public.boardId)!;
    const defs = await loadTypeDefs(tx, board.objectTypeId);
    const d = link.definition;
    const cols = publicColumns(defs, link.view_kind, d, scope.rules.hidden);
    const q = link.allow_search ? (query.q ?? "").trim().slice(0, 200) : "";
    const columns: PublicColumn[] = cols.order.map((c) => "attr" in c
      ? { key: c.attr, name: ATTR_NAMES[c.attr], numeric: false }
      : { key: c.field.key, name: c.field.name, numeric: NUMERIC.has(c.field.type) || (c.field.options.resultType === "number" || c.field.options.resultType === "currency") });
    const page: PublicPage = {
      status: "ok", viewName: link.view_name, boardName: board.name, kind: link.view_kind, columns, rows: [], groupLabels: [], workspaceId: link.workspace_id,
      allowCsv: link.allow_csv, nextCursor: null, lanes: [], card: null, search: { allowed: link.allow_search, q }, embed: !!query.embed,
    };
    // A grouped table sorts by its group first so groups come together.
    const sort: SortSpec[] = [...(d.groupBy && link.view_kind === "table" ? [{ operand: d.groupBy, dir: "asc" as const }] : []), ...d.sort];
    const base = { boardIds: [board.id], sort, search: q || undefined };
    // The predicate already holds the view's filter: the visitor adds only the search, a card or a lane. A
    // visitor is an outsider, so a value shows only when EVERY AI origin behind it came from an evaluated
    // model (lib/ai/client-surfaces.ts). The source check ran first, so every input counts as exposed.
    const list = async (extra: { filter?: Condition; limit: number; cursor?: string | null }) => {
      const pending = listRecords(tx, actor, { ...base, ...extra });
      const res = query.csv ? await pending : await pending.catch(() => ({ rows: [] as RecordRow[], nextCursor: null }));
      const shown = res.rows.flatMap((r) => cols.fields.filter((f) => r.values[f.key] !== null && r.values[f.key] !== undefined).map((field) => ({ recordId: r.id, field, r })));
      if (shown.length) {
        const blank = await aiBlankOnClientSurfaces(tx, link.workspace_id, shown);
        for (const p of shown) if (blank.has(`${p.recordId}:${p.field.id}`)) p.r.values[p.field.key] = null;
      }
      return res;
    };

    if (query.csv) {
      // One snapshot, so an export can't mix versions of a view, its grants or its filters. Never return a
      // partial CSV.
      let cursor: string | null = null;
      let bytes = 0;
      do {
        const batch = await list({ limit: 200, cursor });
        const names = await namesFor(tx, link.workspace_id, cols, batch.rows);
        const shown = batch.rows.map((r) => project(defs, cols, r, names));
        bytes += Buffer.byteLength(JSON.stringify(shown));
        if (bytes > 16 * 1024 * 1024 || page.rows.length + shown.length > 10_000) {
          page.csvTooLarge = true;
          page.rows = [];
          break;
        }
        page.rows.push(...shown);
        cursor = batch.nextCursor;
      } while (cursor);
      return { out: page, outcome: "csv" };
    }
    let outcome: Outcome = query.embed ? "embed" : q ? "search" : "view";
    if (query.record != null) outcome = "card";
    if (query.record != null && cols.order.some((c) => "attr" in c && c.attr === "number")) {
      const n = query.record;
      if (Number.isSafeInteger(n) && n > 0) {
        const one = await list({ filter: { op: "eq", left: { attr: "number" }, right: n }, limit: 1 });
        const r = one.rows[0];
        if (r) page.card = project(defs, cols, r, await namesFor(tx, link.workspace_id, cols, [r]));
      }
    }
    if (link.view_kind === "kanban" && cols.statusField) {
      const sf = cols.statusField;
      const counts = await groupCounts(tx, actor, base, { field: sf.key }).catch(() => [] as Array<{ key: unknown; count: number }>);
      const all: RecordRow[] = [];
      const lanes: Array<{ label: string; colour: string | null; count: number; recs: RecordRow[] }> = [];
      const hiddenStages = new Set(d.kanban?.hidden ?? []); // No lane for a stage the view hides
      for (const s of defs.stages.get(sf.id) ?? []) {
        if (s.archivedAt || hiddenStages.has(s.key)) continue;
        const res = await list({ filter: { op: "eq", left: { field: sf.key }, right: s.key }, limit: KANBAN_PAGE });
        all.push(...res.rows);
        lanes.push({ label: s.label, colour: s.colour ?? null, count: counts.find((c) => c.key === s.key)?.count ?? 0, recs: res.rows });
      }
      const none = counts.find((c) => c.key == null)?.count ?? 0;
      if (none) {
        const res = await list({ filter: { op: "is_empty", left: { field: sf.key } }, limit: KANBAN_PAGE });
        all.push(...res.rows);
        lanes.push({ label: "No stage", colour: null, count: none, recs: res.rows });
      }
      const names = await namesFor(tx, link.workspace_id, cols, all);
      page.lanes = lanes.map((l) => ({ label: l.label, colour: l.colour, count: l.count, rows: l.recs.map((r) => project(defs, cols, r, names)) }));
    } else {
      const cursor = openSealedCursor(query.cursor);
      if (cursor && query.cursor) page.cursor = query.cursor;
      const res = await list({ limit: PAGE, cursor });
      const names = await namesFor(tx, link.workspace_id, cols, res.rows);
      page.rows = res.rows.map((r) => project(defs, cols, r, names));
      page.nextCursor = res.nextCursor ? sealCursor(res.nextCursor) : null;
      // They name the group's value: only for a field the view shows.
      if (d.groupBy && "field" in d.groupBy) {
        const gf = cols.fields.find((x) => x.key === (d.groupBy as { field: string }).field);
        page.groupLabels = res.rows.map((r) => {
          if (!gf) return null;
          const c = cellOf(defs, gf, r.values[gf.key], names);
          return c.kind === "text" ? c.text : c.kind === "chips" ? c.chips.map((x) => x.label).join(", ") || "None" : c.kind === "check" ? (c.on ? "Ticked" : "Not ticked") : "None";
        });
      }
    }
    return { out: page, outcome };
  });
  const repeat = v.inApp && REPEATABLE.has(res.outcome)
    && !rateLimit("sechura.public.refresh_logged", JSON.stringify([found.id, v.ip ?? "", res.outcome, query.q ?? "", query.cursor ?? "", query.record ?? ""]), { max: 1, windowMs: REFRESH_LOG_MS });
  if (!repeat) await logAccess(found, res.outcome, v, query.record ?? undefined);
  return res.out;
}

/**
 * Locked: refused without checking; wrong: counted under the row lock; right: reset. Every refusal spends
 * one hash, so a lock answers no faster than a wrong guess.
 */
export async function unlockPublicLink(token: string, password: string, v: Visitor, now = new Date()): Promise<{ ok: true; cookie: string } | { ok: false; status: "unavailable" | "wrong" | "locked" | "rate_limited" }> {
  if (!rateLimit("sechura.public.ip", v.ip ?? "unknown", PUBLIC_LIMITS.perIp)) return { ok: false, status: "rate_limited" };
  if (!rateLimit("sechura.public.pw", v.ip ?? "unknown", PUBLIC_LIMITS.passwordPerIp)) return { ok: false, status: "rate_limited" };
  const found = await withReadSnapshot((tx) => findLink(tx, token));
  if (!found) { await verifyUserPassword(null, password); return { ok: false, status: "unavailable" }; }
  const r = await withCommandTx(async (tx) => {
    const link = (await loadLinkRow(tx, { id: found.id }))!;
    await one(tx, sql`SELECT 1 FROM public_link WHERE id = ${link.id} FOR UPDATE`);
    const fresh = await one<{ password_hash: string | null; failed_attempts: number; locked_until: unknown; password_version: number }>(tx, sql`
      SELECT password_hash, failed_attempts, locked_until, password_version FROM public_link WHERE id = ${link.id}`);
    const { state } = await linkState(tx, link, now);
    if (state !== "live" || !fresh?.password_hash) { await verifyUserPassword(null, password); return { status: "unavailable" as const, link }; }
    const lockedUntil = toDate(fresh.locked_until);
    if (lockedUntil && lockedUntil > now) { await verifyUserPassword(null, password); return { status: "locked" as const, link }; }
    if (!(await verifyPassword(fresh.password_hash, password.slice(0, 200)))) {
      const n = fresh.failed_attempts + 1;
      const lock = n >= MAX_PASSWORD_FAILURES;
      await tx.execute(sql`UPDATE public_link SET failed_attempts = ${lock ? 0 : n},
        locked_until = ${lock ? new Date(now.getTime() + PASSWORD_LOCK_MS).toISOString() : null}::timestamptz WHERE id = ${link.id}`);
      return { status: lock ? ("locked" as const) : ("wrong" as const), link };
    }
    await tx.execute(sql`UPDATE public_link SET failed_attempts = 0, locked_until = NULL WHERE id = ${link.id}`);
    return { status: "ok" as const, link: { ...link, password_version: fresh.password_version } };
  });
  await logAccess(found, r.status === "ok" ? "password_ok" : r.status === "wrong" ? "password_wrong" : r.status === "locked" ? "password_locked" : "unavailable", v);
  if (r.status === "ok") return { ok: true, cookie: makeUnlock(r.link, now.getTime()) };
  return { ok: false, status: r.status };
}
