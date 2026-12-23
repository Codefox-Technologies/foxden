import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import { rolesOf, type TypeSettings } from "@/lib/core/roles";

/**
 * A board's item card layout. Every part is optional; an absent one follows the default.
 * header default: the first two status fields, the first person field and the first date field
 * sections default: every other field in the board's order, then sub-items; then "Related"
 * hidden default: none
 * tabs default: Updates, Files, Activity
 * A field nobody placed joins the end of the last section, so a new column is never lost. A key that names
 * no live field the reader can see leaves no gap.
 * Pure and client-safe: the card, the server's checks and the API all read it the same way.
 */

export const CARD_TABS = ["updates", "files", "activity"] as const;
export type CardTab = (typeof CARD_TABS)[number];
/** The blocks that aren't fields. A field key can't start with "@". */
export const CARD_BLOCKS = ["@subitems", "@time"] as const;
export type CardBlock = (typeof CARD_BLOCKS)[number];
export const CARD_HEADER_MAX = 8;
export const CARD_SECTIONS_MAX = 20;
export const CARD_SECTION_NAME_MAX = 60;
/** The default second section's name. */
export const RELATED_SECTION = "Related";

export interface CardSection { name: string | null; items: string[] }
export interface CardLayout {
  header?: string[];
  sections?: CardSection[];
  hidden?: string[];
  tabs?: CardTab[];
}
export type CardPart = keyof CardLayout;

export type CardItem = { kind: "field"; key: string; field: FieldDef } | { kind: "block"; key: CardBlock };
export interface ResolvedSection { name: string | null; items: CardItem[] }
export interface ResolvedCard {
  header: FieldDef[];
  sections: ResolvedSection[];
  hidden: CardItem[];
  tabs: CardTab[];
}

export const isCardBlock = (k: string): k is CardBlock => (CARD_BLOCKS as readonly string[]).includes(k);
export const isCardTab = (k: string): k is CardTab => (CARD_TABS as readonly string[]).includes(k);
const LINK_TYPES: readonly string[] = ["link", "dependency"];
/** A button has no value, and the Time block draws a time-tracking field. */
const NO_VALUE: readonly string[] = ["button", "time_tracking"];
const DATE_TYPES: readonly string[] = ["date", "datetime", "date_range"];

export const cardFields = (fields: readonly FieldDef[]): FieldDef[] => fields.filter((f) => !f.archivedAt && !NO_VALUE.includes(f.type));

/** With the type's settings, the default header follows its field roles. */
export type CardFields = readonly FieldDef[] | Pick<ObjectTypeDef, "fields" | "settings">;
export const fieldListOf = (f: CardFields): readonly FieldDef[] => ("fields" in f && !Array.isArray(f) ? f.fields : f as readonly FieldDef[]);
const settingsIn = (f: CardFields): TypeSettings | undefined => ("fields" in f && !Array.isArray(f) ? f.settings : undefined);

/** Each takes the type's role once a person has chosen it, else the first of its kind. */
export function defaultHeader(fields: readonly FieldDef[], settings?: TypeSettings): string[] {
  const live = cardFields(fields);
  const r = rolesOf({ fields: live, settings });
  const firstTwo = live.filter((f) => f.type === "status").slice(0, 2);
  const statuses = r.chosen.status && r.status ? [r.status, ...live.filter((f) => f.type === "status" && f !== r.status)].slice(0, 2) : firstTwo;
  const person = (r.chosen.myWorkPeople ? r.myWorkPeople[0] : undefined) ?? live.find((f) => f.type === "person" || f.type === "people");
  const date = (r.chosen.deadline ? r.deadline.field : null) ?? live.find((f) => DATE_TYPES.includes(f.type));
  return [...statuses, ...(person ? [person] : []), ...(date ? [date] : [])].map((f) => f.key);
}

function defaultSections(fields: readonly FieldDef[], taken: ReadonlySet<string>): CardSection[] {
  const rest = cardFields(fields).filter((f) => !taken.has(f.key));
  const plain = rest.filter((f) => !LINK_TYPES.includes(f.type)).map((f) => f.key);
  const links = rest.filter((f) => LINK_TYPES.includes(f.type)).map((f) => f.key);
  const sub = taken.has("@subitems") ? [] : ["@subitems"];
  const time = taken.has("@time") ? [] : ["@time"];
  return links.length
    ? [{ name: null, items: [...plain, ...sub] }, { name: RELATED_SECTION, items: [...links, ...time] }]
    : [{ name: null, items: [...plain, ...sub, ...time] }];
}

export function resolveCard(layout: CardLayout | null | undefined, fieldsIn: CardFields): ResolvedCard {
  const live = cardFields(fieldListOf(fieldsIn));
  const byKey = new Map(live.map((f) => [f.key, f]));
  const used = new Set<string>();
  const take = (k: string): CardItem | null => {
    if (used.has(k)) return null;
    if (isCardBlock(k)) { used.add(k); return { kind: "block", key: k }; }
    const f = byKey.get(k);
    if (!f) return null;
    used.add(k);
    return { kind: "field", key: k, field: f };
  };
  const header = (layout?.header ?? defaultHeader(live, settingsIn(fieldsIn))).map(take).flatMap((x) => (x?.kind === "field" ? [x.field] : []));
  // Hidden is read before the default sections are laid out; an explicit list is read first, as written.
  const explicit = layout?.sections;
  const sectionsIn = explicit ?? null;
  const placed: ResolvedSection[] = [];
  if (sectionsIn) for (const s of sectionsIn) placed.push({ name: s.name, items: s.items.map(take).filter((x): x is CardItem => !!x) });
  const hidden = (layout?.hidden ?? []).map(take).filter((x): x is CardItem => !!x);
  if (!sectionsIn) for (const s of defaultSections(live, used)) placed.push({ name: s.name, items: s.items.map(take).filter((x): x is CardItem => !!x) });
  const left = [...live.map((f) => f.key), ...CARD_BLOCKS].map(take).filter((x): x is CardItem => !!x);
  if (left.length) {
    if (!placed.length) placed.push({ name: null, items: [] });
    placed[placed.length - 1]!.items.push(...left);
  }
  const tabs = [...new Set((layout?.tabs ?? []).filter(isCardTab))];
  return { header, sections: placed, hidden, tabs: tabs.length ? tabs : [...CARD_TABS] };
}

export function layoutOf(r: ResolvedCard): Required<CardLayout> {
  return {
    header: r.header.map((f) => f.key),
    sections: r.sections.map((s) => ({ name: s.name, items: s.items.map((i) => i.key) })),
    hidden: r.hidden.map((i) => i.key),
    tabs: [...r.tabs],
  };
}

/**
 * `fields` is every field of the type, archived ones included: a layout that names a column archived since
 * is still a good layout. The shape is the op schema's (lib/changesets/ops.ts).
 */
export function cardLayoutProblem(layout: CardLayout, fields: readonly FieldDef[]): string | null {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const seen = new Set<string>();
  const check = (k: string, where: "header" | "body"): string | null => {
    if (seen.has(k)) return `The card lists "${k}" twice.`;
    seen.add(k);
    if (isCardBlock(k)) return where === "header" ? `${k === "@time" ? "Time" : "Sub-items"} can't go at the top of the card.` : null;
    const f = byKey.get(k);
    if (!f) return `"${k}" isn't a field of this board.`;
    if (NO_VALUE.includes(f.type)) return `${f.name} has no value to show on the card.`;
    return null;
  };
  for (const k of layout.header ?? []) { const p = check(k, "header"); if (p) return p; }
  const names = new Set<string>();
  for (const [i, s] of (layout.sections ?? []).entries()) {
    if (s.name === null && i > 0) return "Only the first section of the card can be untitled.";
    if (s.name !== null) {
      const n = s.name.trim().toLowerCase();
      if (names.has(n)) return `Two sections of the card are called "${s.name}".`;
      names.add(n);
    }
    for (const k of s.items) { const p = check(k, "body"); if (p) return p; }
  }
  for (const k of layout.hidden ?? []) { const p = check(k, "body"); if (p) return p; }
  return null;
}

/** A layout of all defaults is stored as none. */
export function compactLayout(l: CardLayout | null | undefined): CardLayout | null {
  if (!l) return null;
  const out: CardLayout = {};
  if (l.header) out.header = l.header;
  if (l.sections) out.sections = l.sections;
  if (l.hidden && l.hidden.length) out.hidden = l.hidden;
  if (l.tabs) out.tabs = l.tabs;
  return Object.keys(out).length ? out : null;
}

type Fields = CardFields;
/** A part is written only once it is changed; until then it stays absent and follows the default. */
const withPart =<P extends CardPart>(l: CardLayout | null, part: P, value: CardLayout[P]): CardLayout => ({ ...(l ?? {}), [part]: value });
const sectionsNow = (l: CardLayout | null, fields: Fields) => layoutOf(resolveCard(l, fields)).sections;

/** The pane as one list: each named section's heading (`§<name>`), then its items. */
export const HEADING = "§";
export function bodyTokens(sections: readonly CardSection[]): string[] {
  return sections.flatMap((s) => [...(s.name !== null ? [`${HEADING}${s.name}`] : []), ...s.items]);
}
export function sectionsOfTokens(tokens: readonly string[]): CardSection[] {
  const out: CardSection[] = [];
  for (const t of tokens) {
    if (t.startsWith(HEADING)) out.push({ name: t.slice(HEADING.length), items: [] });
    else {
      if (!out.length) out.push({ name: null, items: [] });
      out[out.length - 1]!.items.push(t);
    }
  }
  return out.filter((s, i) => !(i === 0 && s.name === null && !s.items.length && out.length > 1));
}

const move = <T>(xs: readonly T[], from: number, to: number): T[] => {
  const out = [...xs];
  const [x] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, x!);
  return out;
};

export function moveInHeader(l: CardLayout | null, fields: Fields, key: string, to: number): CardLayout {
  const header = layoutOf(resolveCard(l, fields)).header;
  const at = header.indexOf(key);
  return at < 0 ? (l ?? {}) : withPart(l, "header", move(header, at, to));
}

export function addToHeader(l: CardLayout | null, fields: Fields, key: string): CardLayout {
  const now = layoutOf(resolveCard(l, fields));
  if (now.header.includes(key) || isCardBlock(key) || now.header.length >= CARD_HEADER_MAX) return l ?? {};
  let next = withPart(l, "header", [...now.header, key]);
  if (l?.sections) next = withPart(next, "sections", now.sections.map((s) => ({ ...s, items: s.items.filter((k) => k !== key) })));
  if (l?.hidden?.includes(key)) next = withPart(next, "hidden", l.hidden.filter((k) => k !== key));
  return next;
}

/** It goes back to the fields pane, where the board's order puts it. */
export function removeFromHeader(l: CardLayout | null, fields: Fields, key: string): CardLayout {
  const now = layoutOf(resolveCard(l, fields));
  const next = withPart(l, "header", now.header.filter((k) => k !== key));
  if (!l?.sections) return next; // The default pane takes it in its place.
  const order = cardFields(fieldListOf(fields)).map((f) => f.key);
  const first = now.sections[0] ?? { name: null, items: [] };
  const rank = order.indexOf(key);
  const at = first.items.findIndex((k) => !isCardBlock(k) && order.indexOf(k) > rank);
  const items = [...first.items];
  items.splice(at < 0 ? items.filter((k) => !isCardBlock(k)).length : at, 0, key);
  return withPart(next, "sections", [{ ...first, items }, ...now.sections.slice(1)]);
}

export function moveInBody(l: CardLayout | null, fields: Fields, token: string, to: number): CardLayout {
  const tokens = bodyTokens(sectionsNow(l, fields));
  const at = tokens.indexOf(token);
  return at < 0 ? (l ?? {}) : withPart(l, "sections", sectionsOfTokens(move(tokens, at, to)));
}

export function setHidden(l: CardLayout | null, fields: Fields, key: string, hide: boolean): CardLayout {
  const now = layoutOf(resolveCard(l, fields));
  if (hide) {
    if (now.hidden.includes(key)) return l ?? {};
    let next = withPart(l, "hidden", [...now.hidden, key]);
    if (now.header.includes(key)) next = withPart(next, "header", now.header.filter((k) => k !== key));
    if (l?.sections) next = withPart(next, "sections", now.sections.map((s) => ({ ...s, items: s.items.filter((k) => k !== key) })));
    return next;
  }
  if (!now.hidden.includes(key)) return l ?? {};
  const next = withPart(l, "hidden", now.hidden.filter((k) => k !== key));
  if (!l?.sections) return next;
  const sections = now.sections.length ? now.sections : [{ name: null, items: [] }];
  return withPart(next, "sections", sections.map((s, i) => (i === sections.length - 1 ? { ...s, items: [...s.items, key] } : s)));
}

export function freshSectionName(l: CardLayout | null, fields: Fields, base = "New section"): string {
  const taken = new Set(sectionsNow(l, fields).flatMap((s) => (s.name ? [s.name.trim().toLowerCase()] : [])));
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export function addSection(l: CardLayout | null, fields: Fields, name: string): CardLayout {
  const sections = sectionsNow(l, fields);
  return sections.length >= CARD_SECTIONS_MAX ? (l ?? {}) : withPart(l, "sections", [...sections, { name, items: [] }]);
}

/** Refused (the layout unchanged) for an empty name or one another section has. */
export function renameSection(l: CardLayout | null, fields: Fields, from: string, to: string): CardLayout {
  const name = to.trim().slice(0, CARD_SECTION_NAME_MAX);
  const sections = sectionsNow(l, fields);
  if (!name || sections.some((s) => s.name !== from && s.name?.trim().toLowerCase() === name.toLowerCase())) return l ?? {};
  return withPart(l, "sections", sections.map((s) => (s.name === from ? { ...s, name } : s)));
}

export function removeSection(l: CardLayout | null, fields: Fields, name: string): CardLayout {
  const tokens = bodyTokens(sectionsNow(l, fields)).filter((t) => t !== `${HEADING}${name}`);
  return withPart(l, "sections", sectionsOfTokens(tokens));
}

export function moveTab(l: CardLayout | null, fields: Fields, tab: CardTab, to: number): CardLayout {
  const tabs = resolveCard(l, fields).tabs;
  const at = tabs.indexOf(tab);
  return at < 0 ? (l ?? {}) : withPart(l, "tabs", move(tabs, at, to));
}

/** The last one shown stays: a card keeps at least one tab. */
export function setTabShown(l: CardLayout | null, fields: Fields, tab: CardTab, shown: boolean): CardLayout {
  const tabs = resolveCard(l, fields).tabs;
  if (shown) return tabs.includes(tab) ? (l ?? {}) : withPart(l, "tabs", [...tabs, tab]);
  if (!tabs.includes(tab) || tabs.length === 1) return l ?? {};
  return withPart(l, "tabs", tabs.filter((t) => t !== tab));
}

/** A hidden field is left out, never masked, so its key doesn't reach the reader in the card's data. */
export function redactLayout(l: CardLayout | null, visible: ReadonlySet<string>): CardLayout | null {
  if (!l) return null;
  const keep = (k: string) => isCardBlock(k) || visible.has(k);
  return {
    ...(l.header ? { header: l.header.filter(keep) } : {}),
    ...(l.sections ? { sections: l.sections.map((s) => ({ ...s, items: s.items.filter(keep) })) } : {}),
    ...(l.hidden ? { hidden: l.hidden.filter(keep) } : {}),
    ...(l.tabs ? { tabs: l.tabs } : {}),
  };
}

/**
 * A layout made without seeing every field gets the hidden ones put back where the stored layout has them,
 * so a person's customising never drops a column for the people who can see it.
 */
export function keepUnseen(stored: CardLayout | null, next: CardLayout | null, visible: ReadonlySet<string>): CardLayout | null {
  if (!stored || !next) return next;
  const unseen = (k: string) => !isCardBlock(k) && !visible.has(k);
  const reinsert = (was: readonly string[], now: readonly string[]): string[] => {
    const out = [...now];
    was.forEach((k, i) => { if (unseen(k) && !out.includes(k)) out.splice(Math.min(i, out.length), 0, k); });
    return out;
  };
  const out: CardLayout = { ...next };
  if (next.header && stored.header) out.header = reinsert(stored.header, next.header);
  if (next.hidden && stored.hidden) out.hidden = reinsert(stored.hidden, next.hidden);
  if (next.sections && stored.sections) {
    const sections = next.sections.map((s) => ({ ...s, items: [...s.items] }));
    for (const s of stored.sections) {
      const lost = s.items.filter(unseen);
      if (!lost.length) continue;
      const home = sections.find((x) => x.name === s.name) ?? sections[sections.length - 1];
      if (home) home.items = reinsert(s.items, home.items);
      else sections.push({ name: s.name, items: lost });
    }
    out.sections = sections;
  }
  return out;
}
