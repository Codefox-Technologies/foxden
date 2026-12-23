/**
 * Pure. Values arrive in the projection's portal form (`portalForm`): stage and choice ids, people and
 * teams as `{ id, name }` (never an email). The pages and the client emails both draw through here, so an
 * email never says more than the page.
 */

export interface FieldDisplay {
  choices?: Array<{ id: string; label: string; colour: string; archived?: boolean }>;
  stages?: Array<{ id: string; key: string; label: string; colour: string; category: string; archived?: boolean }>;
  currency?: string; decimals?: number; max?: number; many?: boolean; resultType?: string;
}

export interface PortalFieldMeta {
  id: string; key: string; name: string; type: string; display: FieldDisplay; position: number;
}

export interface PortalFile { id: string; name: string; contentType: string | null; sizeBytes: number | null }

export type Shown =
  | { kind: "empty" }
  | { kind: "text"; text: string; multiline?: boolean }
  | { kind: "url"; text: string; href: string }
  | { kind: "date"; iso: string; withTime: boolean; end?: string }
  | { kind: "chips"; chips: Array<{ label: string; colour: string }> }
  | { kind: "stage"; label: string; colour: string; category: string }
  | { kind: "people"; people: Array<{ id: string; name: string }> }
  | { kind: "files"; files: PortalFile[] }
  | { kind: "bool"; value: boolean }
  | { kind: "rating"; value: number; max: number };

const COMPUTED = new Set(["formula", "lookup", "rollup", "ai"]);
export const isComputedType = (t: string) => COMPUTED.has(t);
/** They live in `portal_link` rather than a value. */
export const isLinkType = (t: string) => t === "link" || t === "dependency";

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);

export function formatNumber(n: number, max = 2): string {
  return n.toLocaleString("en-GB", { maximumFractionDigits: max });
}
/** In integer minor units. */
export function formatMoney(minor: number, currency = "GBP"): string {
  try {
    const f = new Intl.NumberFormat("en-GB", { style: "currency", currency });
    const digits = f.resolvedOptions().maximumFractionDigits ?? 2;
    return f.format(minor / 10 ** digits);
  } catch {
    return formatNumber(minor / 100);
  }
}
export function formatMinutes(m: number): string {
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

/** By id, or by key for values written by key. Null when none. */
export function stageOf(f: PortalFieldMeta, v: unknown) {
  return f.display.stages?.find((s) => s.id === v || s.key === v) ?? null;
}

function safeHref(s: string): string | null {
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function shownValue(f: PortalFieldMeta, v: unknown): Shown {
  if (f.type === "checkbox") return { kind: "bool", value: v === true };
  if (isEmpty(v)) return { kind: "empty" };
  const text = (t: string, multiline = false): Shown => ({ kind: "text", text: t, ...(multiline ? { multiline } : {}) });
  if (isComputedType(f.type)) {
    switch (f.display.resultType) {
      case "label": return shownValue({ ...f, type: "select" }, v);
      case "person": return shownValue({ ...f, type: "person" }, v);
      case "number": return typeof v === "number" ? text(formatNumber(v, f.display.decimals ?? 2)) : { kind: "empty" };
      case "currency": return typeof v === "number" ? text(formatMoney(v, f.display.currency)) : { kind: "empty" };
      case "date": return { kind: "date", iso: String(v), withTime: false };
      case "datetime": return { kind: "date", iso: String(v), withTime: true };
      case "checkbox": return { kind: "bool", value: v === true };
      default: return typeof v === "string" || typeof v === "number" ? text(String(v)) : { kind: "empty" };
    }
  }
  const choice = (id: unknown) => f.display.choices?.find((c) => c.id === id || c.label === id);
  switch (f.type) {
    case "status": {
      const s = stageOf(f, v);
      return s ? { kind: "stage", label: s.label, colour: s.colour, category: s.category } : { kind: "empty" };
    }
    case "select": { const c = choice(v); return c ? { kind: "chips", chips: [{ label: c.label, colour: c.colour }] } : { kind: "empty" }; }
    case "multi_select": case "tags": {
      const chips = (Array.isArray(v) ? v : []).flatMap((id) => { const c = choice(id); return c ? [{ label: c.label, colour: c.colour }] : []; });
      return chips.length ? { kind: "chips", chips } : { kind: "empty" };
    }
    case "person": case "team": {
      const p = v as { id?: string; name?: string | null };
      return p?.name ? { kind: "people", people: [{ id: String(p.id ?? ""), name: p.name }] } : { kind: "empty" };
    }
    case "people": {
      const people = (Array.isArray(v) ? v : []).flatMap((p) => (p?.name ? [{ id: String(p.id ?? ""), name: String(p.name) }] : []));
      return people.length ? { kind: "people", people } : { kind: "empty" };
    }
    case "file": {
      const files = (Array.isArray(v) ? v : []).flatMap((x) => (x && typeof x.id === "string" && x.name
        ? [{ id: x.id, name: String(x.name), contentType: x.contentType ?? null, sizeBytes: typeof x.sizeBytes === "number" ? x.sizeBytes : null }] : []));
      return files.length ? { kind: "files", files } : { kind: "empty" };
    }
    case "date": return { kind: "date", iso: String(v), withTime: false };
    case "datetime": return { kind: "date", iso: String(v), withTime: true };
    case "date_range": {
      const r = v as { start?: string; end?: string };
      return r?.start ? { kind: "date", iso: r.start, withTime: false, ...(r.end ? { end: r.end } : {}) } : { kind: "empty" };
    }
    case "currency": return typeof v === "number" ? text(formatMoney(v, f.display.currency)) : { kind: "empty" };
    case "percent": return typeof v === "number" ? text(`${formatNumber(v)}%`) : { kind: "empty" };
    case "number": return typeof v === "number" ? text(formatNumber(v, f.display.decimals ?? 6)) : { kind: "empty" };
    case "duration": return typeof v === "number" ? text(formatMinutes(v)) : { kind: "empty" };
    case "rating": return typeof v === "number" ? { kind: "rating", value: Math.max(0, Math.min(10, v)), max: f.display.max ?? 5 } : { kind: "empty" };
    case "location": {
      const l = v as { address?: string | null; lat?: number; lng?: number };
      return text(l?.address ?? (l?.lat !== undefined ? `${l.lat}, ${l.lng}` : ""));
    }
    case "url": {
      const href = typeof v === "string" ? safeHref(v) : null;
      return href ? { kind: "url", text: String(v), href } : text(String(v));
    }
    case "long_text": return typeof v === "string" ? text(v, true) : { kind: "empty" };
    case "signature": return text("Signed");
    default: return typeof v === "string" || typeof v === "number" ? text(String(v)) : { kind: "empty" };
  }
}

/** For history lines and emails. Dates in the en-GB house format, UTC. */
export function plainValue(f: PortalFieldMeta, v: unknown): string {
  const s = shownValue(f, v);
  switch (s.kind) {
    case "empty": return "empty";
    case "text": case "url": return s.text;
    case "date": {
      const d = (iso: string) => new Intl.DateTimeFormat("en-GB", {
        day: "numeric", month: "short", year: "numeric", ...(s.withTime ? { hour: "2-digit", minute: "2-digit" } : {}), timeZone: "UTC",
      }).format(new Date(s.withTime ? iso : `${iso.slice(0, 10)}T00:00:00Z`));
      return s.end ? `${d(s.iso)} to ${d(s.end)}` : d(s.iso);
    }
    case "chips": return s.chips.map((c) => c.label).join(", ");
    case "stage": return s.label;
    case "people": return s.people.map((p) => p.name).join(", ");
    case "files": return s.files.map((x) => x.name).join(", ");
    case "bool": return s.value ? "Yes" : "No";
    case "rating": return `${s.value} of ${s.max}`;
  }
}

/** For ordering a list newest first; NaN-safe. */
export function displayNumber(displayId: string): number {
  const m = /(\d+)$/.exec(displayId);
  return m ? Number(m[1]) : 0;
}
