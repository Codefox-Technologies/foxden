/**
 * Which of the Overview's cards the team sees (Bastian: "How is it
 * looking to have this configurable?"): the list behind the Overview's
 * edit mode (Save for Everyone), saved as the `overview_cards_off`
 * setting that `set_setting` writes too. each person also
 * keeps a layout of their own (`OverviewLayout` below); these two settings are
 * the team's starting layout. A hidden card's numbers stay in sales_overview.
 *
 * Pure and client-safe, because the menu is a client component.
 */
import { isSalesBuiltin, salesFamily } from "@/modules/dashboards/sales-cycle";
import { nextWidgetId, widgetSchema, type BuiltinWidget, type Widget } from "@/modules/dashboards/spec";
import { PERIOD_PRESETS, type PeriodPreset } from "@/modules/reporting/report-query";
import type { OverviewLayoutInput } from "./overview-layout";

export const OVERVIEW_CARDS = [
  { key: "callTargets", name: "Calling targets", line: "Today's and this week's outreach calls against the target, and today's net-new leads processed." },
  { key: "pipelineNow", name: "Qualified pipeline", line: "Open opportunities now, by stage, with their value.", part: "To date" },
  { key: "closeDates", name: "Close dates", line: "Open opportunities by their expected close date, a lane per stage: past close, closing within a week, and later.", part: "To date" },
  { key: "leadsToDate", name: "Leads to date", line: "Every stage leads have reached, and where they stand now.", part: "To date" },
  { key: "outreach", name: "Outreach", line: "Outreach calls against the target, emails, net-new leads processed and booking rates.", part: "In these dates" },
  { key: "outreachAttempts", name: "Outreach attempts", line: "Calls and emails added up into one figure.", part: "In these dates", within: "outreach" },
  { key: "connectRate", name: "Connect rate", line: "Outreach calls answered (a conversation, by its outcome or its talk time) out of those made.", part: "In these dates", within: "outreach" },
  { key: "talkTime", name: "Talk time", line: "Time talking on answered outreach calls.", part: "In these dates", within: "outreach" },
  { key: "avgCall", name: "Average call", line: "Talk time per answered outreach call.", part: "In these dates", within: "outreach" },
  { key: "touchesBySide", name: "Every touch, by side", line: "Calls and emails split into outreach, pipeline and unattributed.", part: "In these dates", within: "outreach" },
  { key: "linkedin", name: "LinkedIn", line: "LinkedIn messages, split the same way, as a row of Every touch, by side.", part: "In these dates", within: "touchesBySide" },
  { key: "outreachPeople", name: "Meetings booked and people approached", line: "Meetings booked, outreach and pipeline, and the people touched.", part: "In these dates", within: "outreach" },
  { key: "outreachPerDay", name: "Outreach per day", line: "Outreach touches day by day.", part: "In these dates", within: "outreach" },
  { key: "meetings", name: "Meetings", line: "Meetings to sit, sat, no-shows and show rate, by the day each meeting sits, against the stretch before.", part: "In these dates" },
  { key: "leadProgress", name: "Lead progress", line: "Leads with a step in these dates, by stage, source and region.", part: "In these dates" },
  { key: "pipelineMovement", name: "Pipeline movement", line: "Added, moved, won and fell off, per pipeline, and NDAs.", part: "In these dates" },
  { key: "commitments", name: "Next commitments", line: "Open tasks, overdue and due today." },
] as const satisfies ReadonlyArray<{ key: string; name: string; line: string; part?: string; within?: string }>;

export type OverviewCardKey = (typeof OVERVIEW_CARDS)[number]["key"];
export const OVERVIEW_CARD_KEYS: readonly OverviewCardKey[] = OVERVIEW_CARDS.map((card) => card.key);

/**
 * What a fresh instance hides. Bastian: "Keep it very simple: targets,
 * pipeline, and outbound / lead-processing numbers. Nothing else", so off are
 * the attempts figure, talk time and the average call ("They become
 * configurable reports"), the connect rate ("should not be represented in the
 * overview, but I should be able to use it as a reporting tool": Reports'
 * Calls tab and the dashboards' Connect rate), LinkedIn ("Move LinkedIn stats
 * off the overview"), pipeline movement ("Remove the pipeline movement
 * widget") and the open tasks (neither targets, pipeline nor outbound). Each
 * stays one tick away.
 */
export const OVERVIEW_CARDS_OFF_DEFAULT: OverviewCardKey[] = ["outreachAttempts", "connectRate", "talkTime", "avgCall", "linkedin", "pipelineMovement", "commitments"];

const loose = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * "outreach_attempts, Meetings" → ["outreachAttempts", "meetings"]: a key in any
 * spelling, or its name. A person's own Overview also hides report cards by
 * their id (`widgetIds`), kept rather than removed (Bastian and Anselm).
 */
export function parseOverviewCardsOff(raw: unknown, refuse: (message: string) => never): OverviewCardKey[];
export function parseOverviewCardsOff(raw: unknown, refuse: (message: string) => never, widgetIds: readonly string[]): OverviewOff[];
export function parseOverviewCardsOff(raw: unknown, refuse: (message: string) => never, widgetIds: readonly string[] = []): OverviewOff[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  const keys: OverviewOff[] = [];
  for (const part of parts) {
    const typed = part.trim();
    if (!typed) continue;
    if (widgetIds.includes(typed)) {
      if (!keys.includes(typed as OverviewOff)) keys.push(typed as OverviewOff);
      continue;
    }
    const card = OVERVIEW_CARDS.find((c) => loose(c.key) === loose(typed) || loose(c.name) === loose(typed));
    if (!card) refuse(`“${typed}” is not an Overview card. Cards: ${OVERVIEW_CARD_KEYS.join(", ")}.`);
    if (!keys.includes(card.key)) keys.push(card.key);
  }
  return keys;
}

/** The card and the cards it sits in, innermost first: LinkedIn, Every touch, by side, Outreach. */
export function overviewCardChain(key: OverviewCardKey): OverviewCardKey[] {
  const card = OVERVIEW_CARDS.find((c) => c.key === key);
  return card && "within" in card ? [key, ...overviewCardChain(card.within)] : [key];
}

/** Whether a card shows: neither it nor any card it sits in is switched off. */
export function overviewCardShown(off: readonly string[], key: OverviewCardKey): boolean {
  return overviewCardChain(key).every((k) => !off.includes(k));
}

type OverviewWidget = Exclude<(typeof OVERVIEW_CARDS)[number], { within: string }>;
/** A card no other card sits in: one of the Overview's widgets, which a person moves. */
export type OverviewWidgetKey = OverviewWidget["key"];
/** The widgets in the order a fresh Overview draws them, which is the order the page had before layouts. */
export const OVERVIEW_WIDGETS = OVERVIEW_CARDS.filter((card): card is OverviewWidget => !("within" in card)).map((card) => card.key);

/**
 * A place on someone's Overview: one of its widgets, or a
 * dashboard widget they put there (Corwin: "if you don't like a certain card,
 * you change it with the existing data that we have"), by its id.
 */
export type OverviewSlot = OverviewWidgetKey | `wdg_${string}`;
/** What a layout hides: a card, or one of the person's own report cards, which stays theirs to show again. */
export type OverviewOff = OverviewCardKey | `wdg_${string}`;

/**
 * The Overview as one person sees it, or the team's starting layout (Anselm,
 * "the configurable dashboard is like the first thing you do in a
 * CRM"): the places in the order drawn, the cards switched off, and the
 * dashboard widgets they added (the dashboards' own model, `widgetSchema`,
 * run by the same report engine). A card inside a widget moves with it, so
 * only widgets have a place in `order`. The team's starting layout has no
 * widgets of its own.
 */
export type OverviewLayout = { order: OverviewSlot[]; off: OverviewOff[]; widgets: Widget[]; cards?: OverviewCardConfigs };

/**
 * The periods a card can keep instead of the page's dates (Corwin: each
 * card "its own period (follow the page's, or a fixed range)"): every period
 * menu's (REP-14).
 */
export const OVERVIEW_CARD_RANGES = PERIOD_PRESETS;
export type OverviewCardRange = PeriodPreset;

/**
 * A part inside one of the Overview's own cards: a figure, a breakdown or a
 * panel, in the order the card draws it. `card` names the part when it is one
 * of the cards above (shown or hidden through `off`, as before); `nested` sits
 * inside the part before it and has no order of its own; `group` keeps the
 * figures and what sits below them apart, each ordered within itself.
 */
export type OverviewPart = { id: string; name: string; card?: OverviewCardKey; nested?: boolean; group?: string };

/**
 * What each of the Overview's own cards can be set to in its Configure panel
 * (Corwin: "properly configurable", "no fake options"): a title where
 * the card has a heading, a period where it counts the page's dates, its
 * parts to show and order, and how many rows a list holds. Width is not one:
 * the Overview's own cards take the whole row.
 */
type OverviewCardOptions = { title?: string; range?: true; parts?: OverviewPart[]; limit?: { min: number; max: number; fallback: number } };
const BREAKDOWNS: OverviewPart[] = [{ id: "stage", name: "Stage" }, { id: "source", name: "Source" }, { id: "region", name: "Region" }];
export const OVERVIEW_CARD_OPTIONS: Record<OverviewWidgetKey, OverviewCardOptions> = {
  callTargets: { parts: [{ id: "today", name: "Outreach calls today" }, { id: "week", name: "Outreach calls this week" }, { id: "netNew", name: "Net-new leads processed today" }] },
  pipelineNow: {
    title: "Qualified pipeline",
    // The weighted value first: the first value is the card's lead box (den canon v9, 7.2), and
    // the canon's Fennec overview leads with it. A person's own order still wins.
    parts: [{ id: "weighted", name: "Weighted pipeline value" }, { id: "total", name: "Total pipeline value" }, { id: "commission", name: "Expected commission" }, { id: "stages", name: "Each pipeline by stage" }],
  },
  closeDates: { title: "Close dates" },
  leadsToDate: { title: "Leads to date", parts: BREAKDOWNS },
  outreach: {
    title: "Outreach",
    range: true,
    parts: [
      { id: "outreachAttempts", name: "Outreach attempts", card: "outreachAttempts", group: "Figures" },
      { id: "calls", name: "Outreach calls", group: "Figures" },
      { id: "emails", name: "Outreach emails", group: "Figures" },
      { id: "netNew", name: "Net-new leads processed", group: "Figures" },
      { id: "connectRate", name: "Connect rate", card: "connectRate", group: "Figures" },
      { id: "talkTime", name: "Talk time", card: "talkTime", group: "Figures" },
      { id: "avgCall", name: "Average call", card: "avgCall", group: "Figures" },
      { id: "perDial", name: "Booked per dial", group: "Figures" },
      { id: "perAnswered", name: "Booked per answered call", group: "Figures" },
      { id: "touchesBySide", name: "Every touch, by side", card: "touchesBySide", group: "Below the figures" },
      { id: "linkedin", name: "LinkedIn row", card: "linkedin", nested: true, group: "Below the figures" },
      { id: "outreachPeople", name: "Meetings booked and people approached", card: "outreachPeople", group: "Below the figures" },
      { id: "outreachPerDay", name: "Outreach per day", card: "outreachPerDay", group: "Below the figures" },
    ],
  },
  meetings: {
    title: "Meetings",
    range: true,
    parts: [{ id: "toSit", name: "Meetings to sit" }, { id: "sat", name: "Sat" }, { id: "noShows", name: "No-shows" }, { id: "showRate", name: "Show rate" }, { id: "notMarked", name: "Meetings not marked yet" }],
  },
  leadProgress: { title: "Lead progress", range: true, parts: BREAKDOWNS },
  pipelineMovement: {
    title: "Pipeline movement",
    range: true,
    parts: [{ id: "added", name: "Added" }, { id: "moved", name: "Moved" }, { id: "won", name: "Won" }, { id: "lost", name: "Fell off" }, { id: "stages", name: "Each stage reached" }, { id: "nda", name: "Agreements sent and signed" }],
  },
  commitments: { title: "Next commitments", limit: { min: 1, max: 20, fallback: 5 } },
};

/** One of the Overview's own cards as somebody set it; none of it set is the card as it comes. */
export type OverviewCardConfig = { title?: string; range?: OverviewCardRange; parts?: string[]; hidden?: string[]; limit?: number };
export type OverviewCardConfigs = Partial<Record<OverviewWidgetKey, OverviewCardConfig>>;

/**
 * Card settings typed in (set_overview_layout's cards, the team's
 * overview_cards_config): only what each card has, refused in a sentence
 * otherwise. A part that is one of the cards above is shown or hidden with
 * `off`, so `hidden` names only the others. Empty settings are dropped.
 */
export function parseOverviewCardConfigs(raw: unknown, refuse: (message: string) => never): OverviewCardConfigs {
  if (raw === undefined || raw === null || raw === "") return {};
  if (typeof raw !== "object" || Array.isArray(raw)) refuse("cards is an object of card key to its settings, e.g. {\"meetings\": {\"range\": \"this_week\"}}.");
  const out: OverviewCardConfigs = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isOverviewWidget(key)) refuse(`“${key}” is not one of the Overview's own cards. Cards: ${OVERVIEW_WIDGETS.join(", ")}.`);
    const options = OVERVIEW_CARD_OPTIONS[key];
    if (!value || typeof value !== "object" || Array.isArray(value)) refuse(`${key}'s settings are an object.`);
    const { title, range, parts, hidden, limit, ...rest } = value as Record<string, unknown>;
    const extra = Object.keys(rest)[0];
    if (extra) refuse(`${key} has no “${extra}”. A card takes title, range, parts, hidden and limit, where it has them.`);
    const ids = (options.parts ?? []).map((p) => p.id);
    const list = (name: string, v: unknown) => {
      if (v === undefined) return undefined;
      if (!ids.length) refuse(`${key} has no parts.`);
      if (!Array.isArray(v)) refuse(`${key}'s ${name} is a list of its parts: ${ids.join(", ")}.`);
      const bad = v.find((id) => !ids.includes(String(id)));
      if (bad !== undefined) refuse(`“${String(bad)}” is not a part of ${key}. Its parts: ${ids.join(", ")}.`);
      return [...new Set(v.map(String))];
    };
    const config: OverviewCardConfig = {};
    if (title !== undefined && title !== null && String(title).trim()) {
      if (!options.title) refuse(`${key} has no heading to rename.`);
      config.title = String(title).trim().slice(0, 80);
    }
    if (range !== undefined && range !== null && range !== "") {
      if (!options.range) refuse(`${key} does not count the page's dates, so it keeps no period of its own.`);
      // A card saved earlier says week or month.
      const named = range === "week" ? "this_week" : range === "month" ? "this_month" : range;
      if (!OVERVIEW_CARD_RANGES.includes(named as OverviewCardRange)) refuse(`range is ${OVERVIEW_CARD_RANGES.join(", ")}, or none to follow the page's dates.`);
      config.range = named as OverviewCardRange;
    }
    const order = list("parts", parts);
    if (order?.length) config.parts = order;
    const off = list("hidden", hidden);
    const asCard = off?.find((id) => options.parts!.find((p) => p.id === id)!.card);
    if (asCard) refuse(`${asCard} is a card of its own: switch it off with off.`);
    if (off?.length) config.hidden = off;
    if (limit !== undefined && limit !== null) {
      const n = Number(limit);
      if (!options.limit) refuse(`${key} has no rows to limit.`);
      if (!Number.isInteger(n) || n < options.limit.min || n > options.limit.max) refuse(`${key}'s limit is a whole number from ${options.limit.min} to ${options.limit.max}.`);
      config.limit = n;
    }
    if (Object.keys(config).length) out[key] = config;
  }
  return out;
}

/** Stored card settings, a card whose settings no longer parse dropped (a part retired), never the layout. */
export function readOverviewCardConfigs(raw: unknown): OverviewCardConfigs {
  if (!raw || typeof raw !== "object") return {};
  const out: OverviewCardConfigs = {};
  for (const [key, value] of Object.entries(raw)) {
    try {
      Object.assign(out, parseOverviewCardConfigs({ [key]: value }, (message) => { throw new Error(message); }));
    } catch {
      // ponytail: dropped quietly; the card shows as it comes.
    }
  }
  return out;
}

/**
 * The parts a card draws, in its order: those somebody ordered first, then the
 * rest in the card's own order; a part that is a card shows by `off`, the
 * others unless hidden.
 */
export function overviewParts(key: OverviewWidgetKey, cards: OverviewCardConfigs | undefined, off: readonly string[]): string[] {
  const all = OVERVIEW_CARD_OPTIONS[key].parts ?? [];
  const config = cards?.[key];
  const ids = all.map((p) => p.id);
  const order = [...new Set([...(config?.parts ?? []).filter((id) => ids.includes(id)), ...ids])];
  return order.filter((id) => {
    const part = all.find((p) => p.id === id)!;
    return part.card ? overviewCardShown(off, part.card) : !config?.hidden?.includes(id);
  });
}

/** A dashboard widget as it is picked, before it has an id on this Overview. */
export type DraftWidget = Widget extends infer W ? (W extends Widget ? Omit<W, "id"> : never) : never;

/** Whether a place holds one of the Overview's own widgets, rather than a dashboard widget. */
export const isOverviewWidget = (key: unknown): key is OverviewWidgetKey => OVERVIEW_WIDGETS.includes(key as OverviewWidgetKey);
const isCard = (key: unknown): key is OverviewCardKey => OVERVIEW_CARD_KEYS.includes(key as OverviewCardKey);

/** Each place once, in the order given, then any widget the list leaves out (one added later, a widget just added) in their own order. */
export function overviewOrder(keys: readonly unknown[], widgetIds: readonly string[] = []): OverviewSlot[] {
  const added = (key: unknown) => isOverviewWidget(key) || widgetIds.includes(key as string);
  return [...new Set([...keys.filter(added), ...OVERVIEW_WIDGETS, ...widgetIds])] as OverviewSlot[];
}

/**
 * An order typed in (`overview_cards_order`, set_overview_layout): cards by
 * key or name, as `parseOverviewCardsOff` reads them, widgets only, and the
 * ids of the person's own dashboard widgets (`widgetIds`) where they have them.
 */
export function parseOverviewOrder(raw: unknown, refuse: (message: string) => never, widgetIds: readonly string[] = []): OverviewSlot[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v).trim()) : String(raw ?? "").split(",").map((v) => v.trim());
  const slots = parts.filter(Boolean).map((part) => (widgetIds.includes(part) ? part : parseOverviewCardsOff([part], refuse)[0]!));
  const inside = slots.find((key) => isCard(key) && !isOverviewWidget(key));
  if (inside) {
    const card = OVERVIEW_CARDS.find((c) => c.key === inside)!;
    refuse(`“${card.name}” sits inside another card and moves with it, so it takes no place of its own. Widgets: ${OVERVIEW_WIDGETS.join(", ")}.`);
  }
  return overviewOrder(slots, widgetIds);
}

/** A stored widget list, each checked by the dashboards' schema. */
export function readOverviewWidgets(raw: unknown): Widget[] {
  // ponytail: a widget that stops parsing (a builtin retired) is dropped, where a dashboard keeps it as unavailable.
  return Array.isArray(raw) ? raw.flatMap((item) => {
    const parsed = widgetSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  }) : [];
}

/**
 * A person's saved layout read back from `users.overview_layout`: unknown
 * keys dropped and the order completed, so a widget added in a later release
 * still draws. Null when they have none and follow the team's.
 *
 * ponytail: a widget added later shows on a saved layout even where the team's
 * starting layout hides it; follow the team's off list for unseen keys if that matters.
 */
export function readOverviewLayout(raw: unknown): OverviewLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const { order, off, widgets: stored, cards } = raw as { order?: unknown; off?: unknown; widgets?: unknown; cards?: unknown };
  const widgets = readOverviewWidgets(stored);
  return {
    order: overviewOrder(Array.isArray(order) ? order : [], widgets.map((w) => w.id)),
    off: Array.isArray(off) ? [...new Set(off.filter((key) => isCard(key) || widgets.some((w) => w.id === key)))] : [],
    widgets,
    cards: readOverviewCardConfigs(cards),
  };
}

/** What can take a place on the Overview: one of its own widgets, or a dashboard widget. */
export type OverviewPick = { card: OverviewWidgetKey } | { widget: DraftWidget };

/**
 * `pick` put on the Overview: in the place of `at` (the Change menu, which
 * takes `at` off), or at the end (Add a card). A widget of the Overview's own
 * is switched back on and moved there; a dashboard widget gets the next id.
 */
export function placeOnOverview(layout: OverviewLayout, pick: OverviewPick, at: OverviewSlot | null = null): OverviewLayout {
  const slot = "card" in pick ? pick.card : (nextWidgetId([...layout.widgets.map((w) => w.id), ...layout.order]) as OverviewSlot);
  if (slot === at) return layout;
  const order = layout.order.filter((key) => key !== slot);
  order.splice(at && order.includes(at) ? order.indexOf(at) : order.length, 0, slot);
  const placed: OverviewLayout = {
    order,
    off: layout.off.filter((key) => key !== slot),
    cards: layout.cards,
    widgets: "card" in pick ? layout.widgets : [...layout.widgets, { ...pick.widget, id: slot } as Widget],
  };
  return at ? removeFromOverview(placed, at) : placed;
}

/** A place taken off the Overview: its own widget switched off (one tick brings it back), a dashboard widget dropped. */
export function removeFromOverview(layout: OverviewLayout, slot: OverviewSlot): OverviewLayout {
  if (isOverviewWidget(slot)) return hideOnOverview(layout, slot, true);
  return { ...layout, order: layout.order.filter((key) => key !== slot), off: layout.off.filter((key) => key !== slot), widgets: layout.widgets.filter((w) => w.id !== slot) };
}

/** A place hidden or shown again, kept where it is with how it is set (Anselm: "not just remove it, make it configurable"). */
export function hideOnOverview(layout: OverviewLayout, slot: OverviewOff, hide: boolean): OverviewLayout {
  if (hide === layout.off.includes(slot)) return layout;
  return { ...layout, off: hide ? [...layout.off, slot] : layout.off.filter((key) => key !== slot) };
}

/** A place moved one step up or down among the places in `order`, hidden ones included (the Cards menu's arrows). */
export function moveOnOverview(layout: OverviewLayout, slot: OverviewSlot, by: -1 | 1): OverviewLayout {
  const order = [...layout.order];
  const at = order.indexOf(slot);
  const to = at + by;
  if (at < 0 || to < 0 || to >= order.length) return layout;
  [order[at], order[to]] = [order[to]!, order[at]!];
  return { ...layout, order };
}

/** The places the Overview draws, in order. */
export function overviewShown(layout: OverviewLayout): OverviewSlot[] {
  const ids = new Set(layout.widgets.map((w) => w.id));
  return layout.order.filter((key) => (isOverviewWidget(key) ? overviewCardShown(layout.off, key) : ids.has(key) && !layout.off.includes(key)));
}

/**
 * The places drawn in `shown`'s new order, each where one of them was, so a
 * hidden widget keeps its place in `order` (as the record layouts do).
 */
export function reorderOverview(layout: OverviewLayout, shown: readonly OverviewSlot[]): OverviewSlot[] {
  const moved = new Set(shown);
  const queue = [...shown];
  return layout.order.map((key) => (moved.has(key) ? queue.shift()! : key));
}

/**
 * What a dashboard widget counts, as the Overview's parts say it: To date
 * when it reads now, In these dates when it follows the dates, none when it
 * keeps a period of its own (its head says which).
 */
function widgetPart(widget: Widget): string | undefined {
  if (widget.kind === "report") return widget.config.ownPeriod ? undefined : widget.config.query.dateRange ? "In these dates" : "To date";
  if (widget.kind === "builtin" && isSalesBuiltin(widget.config.builtin)) {
    if (salesFamily(widget.config.builtin).kind === "now") return "To date";
    return widget.config.params?.range ? undefined : "In these dates";
  }
  return undefined;
}

/** "To date", "In these dates", or none: what a place counts, and so the heading it sits under. */
function overviewWidgetPart(key: OverviewSlot, widgets: readonly Widget[] = [], cards?: OverviewCardConfigs): string | undefined {
  if (!isOverviewWidget(key)) {
    const widget = widgets.find((w) => w.id === key);
    return widget && widgetPart(widget);
  }
  // A card that keeps its own period sits under no heading; its head says which.
  if (cards?.[key]?.range) return undefined;
  const card = OVERVIEW_CARDS.find((c) => c.key === key);
  return card && "part" in card ? card.part : undefined;
}

/** One heading's worth of the Overview: its part (or none), which run of that part it is, and its widgets. */
type OverviewRun = { id: string; part?: string; nth: number; keys: OverviewSlot[] };

/**
 * The widgets a layout shows, neighbours that count the same way run under
 * one heading, so wherever a widget is moved it still sits under what it
 * counts; `nth` counts the runs of a part (only the first carries the dates'
 * controls). The page and its skeleton both draw these runs, so the skeleton
 * follows the person's layout (Corwin).
 */
export function overviewRuns(layout: OverviewLayout): OverviewRun[] {
  const runs: OverviewRun[] = [];
  for (const key of overviewShown(layout)) {
    const part = overviewWidgetPart(key, layout.widgets, layout.cards);
    const last = runs.at(-1);
    if (part && last?.part === part) { last.keys.push(key); continue; }
    const nth = runs.filter((r) => r.part === part).length;
    const base = part === "To date" ? "to-date-title" : part === "In these dates" ? "in-dates-title" : key;
    runs.push({ id: nth ? `${base}-${nth}` : base, part, nth, keys: [key] });
  }
  return runs;
}

/** Tailwind writes only classes it can see: a place's width, the Overview's own widgets and a phone always the full row. */
const SPAN: Record<number, string> = { 3: "col-span-12 lg:col-span-6 xl:col-span-3", 4: "col-span-12 lg:col-span-4", 6: "col-span-12 lg:col-span-6", 8: "col-span-12 lg:col-span-8" };
export function overviewSpan(key: OverviewSlot, widgets: readonly Widget[]): string {
  return overviewSpanOf(widgets.find((w) => w.id === key)?.w);
}
/** The same, for a width (the edit mode's resize corner draws the width it would snap to). */
export const overviewSpanOf = (w: number | undefined): string => SPAN[w ?? 12] ?? "col-span-12";

/**
 * The format a ready-made widget is in, as the Change menu groups them (Corwin,
 * "the formats that we have"): one number, a chart over time, a
 * breakdown into groups, or a table of rows.
 */
export type OverviewFormat = "number" | "time" | "breakdown" | "table";
export function widgetFormat(config: { viz?: unknown; query?: { groupBy?: { bucket?: unknown } } }): OverviewFormat {
  if (config.viz === "number") return "number";
  if (config.viz === "table" || config.viz === "list") return "table";
  return config.viz === "line" || config.query?.groupBy?.bucket ? "time" : "breakdown";
}

/**
 * What Done with "Save for: Everyone" makes the team's starting layout (Corwin):
 * the Overview's own cards, in this order and on or off, through the
 * same two settings as before, and how each is set (overview_cards_config). Report cards stay the admin's own, since the
 * team's layout holds the Overview's own cards only. `keepOwn` is whether the
 * admin keeps a layout of their own afterwards: only when it has report cards
 * the team's would drop; otherwise they follow the team's like everyone else.
 */
export function teamLayoutFrom(layout: OverviewLayout): { order: OverviewWidgetKey[]; off: OverviewCardKey[]; cards: OverviewCardConfigs; keepOwn: boolean } {
  return { order: layout.order.filter(isOverviewWidget), off: layout.off.filter(isCard), cards: layout.cards ?? {}, keepOwn: layout.widgets.length > 0 };
}

/**
 * A ready-made card's title left empty takes the card's own name (`names`, a
 * builtin's id to its title), so the Configure panel's Title can be cleared
 * while typing and Done still saves a name (Corwin). The same layout
 * back when no title is empty.
 */
export function withDefaultTitles(layout: OverviewLayout, names: Record<string, string>): OverviewLayout {
  const blank = (w: Widget): w is BuiltinWidget => w.kind === "builtin" && !w.title.trim() && !!names[w.config.builtin];
  if (!layout.widgets.some(blank)) return layout;
  return { ...layout, widgets: layout.widgets.map((w) => (blank(w) ? { ...w, title: names[w.config.builtin]! } : w)) };
}

/**
 * What Done saves, in one call (Corwin: one save on Done): nothing when
 * nothing changed and it is for the person alone; for Everyone the team's
 * starting layout, then the admin's own layout or none (they follow the
 * team's); a Reset to the team's that was kept, the reset; else the whole
 * layout as it now stands, its order with it.
 */
export function overviewDoneSaves(shown: OverviewLayout, saved: OverviewLayout, team: OverviewLayout, reset: boolean, scope: "me" | "everyone"): OverviewLayoutInput[] | null {
  const changed = JSON.stringify(shown) !== JSON.stringify(saved) || reset;
  if (!changed && scope !== "everyone") return null;
  const mine = { order: shown.order, off: shown.off, widgets: shown.widgets, cards: shown.cards ?? {} };
  if (scope === "everyone") {
    const teamNow = teamLayoutFrom(shown);
    return [{ scope: "everyone", order: teamNow.order, off: teamNow.off, cards: teamNow.cards }, teamNow.keepOwn ? mine : { reset: true }];
  }
  return reset && JSON.stringify(shown) === JSON.stringify(team) ? [{ reset: true }] : [mine];
}
