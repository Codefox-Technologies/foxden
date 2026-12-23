import { isComputedType, isLinkType, type PortalFieldMeta } from "./format";

/**
 * Pure. Every part left unset is the portal's default. The board's client-facing name and field labels are
 * not here: the projection writes them over `portal_board.name` and `portal_field.name`, so every page and
 * email uses them without knowing there is a choice.
 */

/** The record page's main sections, in the order they are drawn. */
export const PORTAL_SECTIONS = ["details", "links", "conversation"] as const;
export type PortalSection = (typeof PORTAL_SECTIONS)[number];

export const PORTAL_WORD_KEYS = ["item", "items", "details", "conversation", "activity"] as const;
export type PortalWordKey = (typeof PORTAL_WORD_KEYS)[number];
export type PortalWords = Record<PortalWordKey, string>;
export const DEFAULT_WORDS: PortalWords = { item: "item", items: "items", details: "Details", conversation: "Conversation", activity: "Activity" };

/** Every id is an exposed field of the board. */
export interface ProjectedLayout {
  /** The list's columns, in order. */
  list?: string[];
  /** The fields a card shows (the phone list and the board view), in order. */
  cards?: string[];
  /** The fields a record of this board shows where it appears as a link on another record. */
  linked?: string[];
  /** The record page's fields: these first, in this order, then the rest in board order. */
  details?: string[];
  /** The main status: the record's chip, the stage filter, the stage mix on Home. */
  status?: string;
  /** "off" for no board view. */
  kanban?: string | "off";
  sections?: PortalSection[];
  words?: Partial<PortalWords>;
}

/** When nobody has chosen. */
const DEFAULT_LIST = 5;
const DEFAULT_CARD = 4;
const DEFAULT_LINKED = 3;

export interface ResolvedLayout {
  status: PortalFieldMeta | null;
  kanban: PortalFieldMeta | null;
  list: PortalFieldMeta[];
  cards: PortalFieldMeta[];
  /** The status is the column, so it isn't said again. */
  kanbanCards: PortalFieldMeta[];
  /** The main status is left out: it is the page's chip. */
  details: PortalFieldMeta[];
  /** Null: the first three fields with a value to show, item by item (linkedFields). */
  linked: PortalFieldMeta[] | null;
  sections: PortalSection[];
  words: PortalWords;
}

const inOrder = (fields: PortalFieldMeta[]) => [...fields].sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const hasStages = (f: PortalFieldMeta) => f.type === "status" && (f.display.stages?.length ?? 0) > 0;

/** In the ids' order, each once, keeping only those `keep` allows. */
function pick(ids: string[] | undefined, fields: PortalFieldMeta[], keep: (f: PortalFieldMeta) => boolean): PortalFieldMeta[] | null {
  if (!Array.isArray(ids)) return null;
  const byId = new Map(fields.map((f) => [f.id, f]));
  const out: PortalFieldMeta[] = [];
  for (const id of ids) {
    const f = byId.get(id);
    if (f && keep(f) && !out.includes(f)) out.push(f);
  }
  return out;
}

/** A blank or missing word is the default. */
const wordOf = (words: Partial<PortalWords> | undefined, k: PortalWordKey) => (typeof words?.[k] === "string" && words[k]!.trim()) || DEFAULT_WORDS[k];

/** `fields` as portal_field holds them. Each missing part is the default. */
export function resolveLayout(fields: PortalFieldMeta[], layout: ProjectedLayout | null | undefined): ResolvedLayout {
  const all = inOrder(fields);
  const l = layout ?? {};
  const values = all.filter((f) => !isLinkType(f.type));
  const explicitStatus = l.status ? values.find((f) => f.id === l.status && hasStages(f)) : undefined;
  // The first status field, in board order.
  const status = explicitStatus ?? values.find(hasStages) ?? null;
  const kanban = l.kanban === "off" ? null : (l.kanban ? values.find((f) => f.id === l.kanban && hasStages(f)) : undefined) ?? status;
  // The status first, then the board's other values but long text, as many as fit.
  const plain = [...(status ? [status] : []), ...values.filter((f) => f !== status && f.type !== "long_text")];
  const list = pick(l.list, values, () => true) ?? plain.slice(0, DEFAULT_LIST);
  const cards = pick(l.cards, values, () => true) ?? plain.slice(0, DEFAULT_CARD);
  const first = pick(l.details, values, (f) => f !== status) ?? [];
  const details = [...first, ...values.filter((f) => f !== status && !first.includes(f))];
  const sections = Array.isArray(l.sections) && l.sections.length === PORTAL_SECTIONS.length && PORTAL_SECTIONS.every((s) => l.sections!.includes(s))
    ? [...l.sections] : [...PORTAL_SECTIONS];
  return {
    status, kanban, list, cards, kanbanCards: cards.filter((f) => f !== kanban), details,
    linked: pick(l.linked, values, () => true), sections,
    words: Object.fromEntries(PORTAL_WORD_KEYS.map((k) => [k, wordOf(l.words, k)])) as PortalWords,
  };
}

/**
 * The ones chosen, or the first three in board order that have a value to show (a calculation blanked for
 * the account counts as none).
 */
export function linkedFields(target: ResolvedLayout, fields: PortalFieldMeta[], values: Record<string, unknown>): PortalFieldMeta[] {
  if (target.linked) return target.linked;
  return inOrder(fields).filter((f) => !isComputedType(f.type) || values[f.id] !== null).slice(0, DEFAULT_LINKED);
}

export const countOf = (n: number, words: PortalWords) => `${n} ${n === 1 ? words.item : words.items}`;
export const headingOf = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Fields by id; only the parts someone set are stored. A field later taken out of the portal keeps its
 * place here, but nothing names it to clients while it is out (projectLayout).
 */
export interface StoredLayout extends Omit<ProjectedLayout, "words"> {
  name?: string;
  labels?: Record<string, string>;
  words?: Partial<PortalWords>;
}
export const LIST_PARTS = ["list", "cards", "linked", "details"] as const;

/** As `set_board_portal`'s `layout` names them. */
export const LAYOUT_PARTS = ["name", "labels", "list", "cards", "linked", "details", "status", "kanban", "sections", "words"] as const;

/** A field `keyOf` can't name (archived, dropped) is left out. */
export function keyedLayout(stored: StoredLayout | null | undefined, keyOf: (id: string) => string | undefined): StoredLayout | null {
  if (!stored) return null;
  const out: StoredLayout = { ...stored };
  const keys = (ids: string[]) => ids.flatMap((id) => (keyOf(id) ? [keyOf(id)!] : []));
  for (const part of LIST_PARTS) if (stored[part]) out[part] = keys(stored[part]!);
  if (stored.labels) {
    out.labels = Object.fromEntries(Object.entries(stored.labels).flatMap(([id, v]) => (keyOf(id) ? [[keyOf(id)!, v]] : [])));
    if (!Object.keys(out.labels).length) delete out.labels;
  }
  for (const part of ["status", "kanban"] as const) {
    const v = stored[part];
    if (v && v !== "off") { if (keyOf(v)) out[part] = keyOf(v)!; else delete out[part]; }
  }
  return Object.keys(out).length ? out : null;
}

/** Whatever it is now: every part, given or reset. */
export function wholeLayout(target: StoredLayout | null | undefined): Record<(typeof LAYOUT_PARTS)[number], unknown> {
  return Object.fromEntries(LAYOUT_PARTS.map((p) => [p, target?.[p] ?? null])) as Record<(typeof LAYOUT_PARTS)[number], unknown>;
}
