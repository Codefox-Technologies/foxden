"use client";

import { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeftRight, ArrowUp, Copy, EyeOff, LayoutList, Loader2, Pencil, RotateCcw, Settings2 } from "lucide-react";
import { buttonClass } from "@brand/react/controls";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { useConfirm } from "@brand/react/Dialog";
import { toast } from "@brand/react/toast-store";
import { Skeleton } from "@brand/react/Skeleton";
import { FluidChartSkeleton } from "@brand/react/FluidCharts";
import { AddCardTile, EditBar, EditCard, type CardAction, type EditScope } from "@/components/edit-mode";
import { useSortable } from "@/components/sortable";
import { nextWidgetId, type Widget } from "@/modules/dashboards/spec";
import {
  OVERVIEW_CARD_OPTIONS,
  OVERVIEW_CARDS,
  OVERVIEW_WIDGETS,
  isOverviewWidget,
  overviewCardChain,
  overviewCardShown,
  overviewDoneSaves,
  overviewOrder,
  overviewRuns,
  overviewShown,
  overviewSpan,
  overviewSpanOf,
  hideOnOverview,
  moveOnOverview,
  placeOnOverview,
  removeFromOverview,
  reorderOverview,
  teamLayoutFrom,
  withDefaultTitles,
  type DraftWidget,
  type OverviewCardConfig,
  type OverviewCardKey,
  type OverviewLayout,
  type OverviewOff,
  type OverviewPick,
  type OverviewSlot,
  type OverviewWidgetKey,
} from "@/modules/settings/overview-cards";
import { isPageCardDraft, WidgetBuilder, type BuilderCatalog } from "./dashboard/widget-builder";
import { OverviewConfigure } from "./overview-configure";
import { useRecordWords } from "@/components/record-words";
import { overviewCatalogAction, previewOverviewCardAction, saveOverviewLayoutAction } from "./overview-layout-actions";

/** What the page hands the parts' heads: the line beside each name, and the dates' controls under the first In these dates. */
type OverviewHeads = { toDate: ReactNode; dates: ReactNode; controls: ReactNode; below: ReactNode };

/** A dashboard widget's card while it is counted: its head, then the shape of its chart. */
export function OverviewWidgetSkeleton({ widget }: { widget: Widget }) {
  const viz = widget.kind === "report" ? widget.config.viz : undefined;
  const form = viz === "number" ? "stack" : viz === "line" ? "trend" : viz === "column" ? "columns" : viz === "funnel" ? "funnel" : viz === "pie" ? "gauge" : "bars";
  return (
    <div aria-hidden className="fx-card overflow-hidden">
      <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-4">
        <Skeleton width={160} height={16} />
        <Skeleton width={96} height={20} pill />
      </div>
      <div className="px-5 py-5"><FluidChartSkeleton form={form} rows={3} /></div>
    </div>
  );
}

/**
 * Whether the Overview is in edit mode, shared by the header's Edit button and
 * the board. Not the address: a search parameter of its own makes Next draw the
 * page again from scratch, every card unmounted and mounted, which was most of
 * the time Edit took to open (Corwin). `?edit=1` still opens it.
 */
let editingNow = false;
const editors = new Set<() => void>();
function setEditing(on: boolean) {
  editingNow = on;
  editors.forEach((tell) => tell());
  // A page opened at ?edit=1 drops it on leaving, so a reload does not open it again.
  if (!on && new URLSearchParams(window.location.search).has("edit")) {
    const url = new URL(window.location.href);
    url.searchParams.delete("edit");
    window.history.replaceState(null, "", url);
  }
}
/**
 * When this tab last saved its Overview, by the server's clock. A page drawn
 * before it is an old copy the browser kept (Back, Forward), which would show
 * the cards as they were before Done (Corwin: "when I change the places
 * it does not save").
 */
let savedAt = 0;
function useEditing() {
  return useSyncExternalStore(
    (tell) => {
      editors.add(tell);
      return () => editors.delete(tell);
    },
    () => editingNow,
    () => false,
  );
}

/**
 * What the header's Cards menu works on, published by the board: the layout it
 * shows (the saved one, or edit mode's draft) and how to change it, so the
 * menu and the big edit mode are one layout (Corwin).
 */
type CardsApi = { layout: OverviewLayout; nameOf: (key: OverviewSlot) => string; change: (next: OverviewLayout) => void; editing: boolean; status: { error?: string; saved?: string } };
let cardsApi: CardsApi | null = null;
const cardsReaders = new Set<() => void>();
function publishCards(api: CardsApi | null) {
  cardsApi = api;
  cardsReaders.forEach((tell) => tell());
}

/**
 * "Cards" beside Edit (Bastian and Anselm: a card nobody here uses is
 * hidden, not removed, "make it configurable"; Corwin: a short dropdown on top
 * of the big edit, in sync with it): every card on the Overview, hidden ones
 * included, a tick to show or hide it and arrows to move it. Outside edit mode
 * each change saves at once, for this person; in edit mode it changes the
 * draft, which Done saves. A hidden card keeps how it is set.
 */
export function OverviewCardsMenu() {
  const api = useSyncExternalStore(
    (tell) => {
      cardsReaders.add(tell);
      return () => cardsReaders.delete(tell);
    },
    () => cardsApi,
    () => null,
  );
  const words = useRecordWords();
  const trigger = (
    <>
      <LayoutList className="size-4" aria-hidden />
      Cards
    </>
  );
  if (!api) return <button type="button" className={buttonClass({ variant: "secondary" })} disabled>{trigger}</button>;
  const { layout, change, nameOf, editing, status } = api;
  const slots = layout.order.filter((key) => isOverviewWidget(key) || layout.widgets.some((w) => w.id === key));
  const arrow = "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-30 pointer-coarse:size-10";
  const tick = (key: OverviewOff, label: string, depth: number, parentOff: boolean) => (
    <label className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-secondary ${depth === 1 ? "ml-6" : depth > 1 ? "ml-12" : ""} ${parentOff ? "cursor-not-allowed opacity-50" : ""}`}>
      <input type="checkbox" className="size-4 shrink-0" checked={!layout.off.includes(key) && !parentOff} disabled={parentOff} onChange={(event) => change(hideOnOverview(layout, key, !event.target.checked))} />
      <span className="min-w-0 text-sm break-words">{label}</span>
    </label>
  );
  return (
    <Popover>
      <PopoverTrigger className={buttonClass({ variant: "secondary" })}>{trigger}</PopoverTrigger>
      <PopoverContent align="end" aria-label="Cards on your Overview" className="max-h-[min(40rem,calc(100dvh-16px))] w-[22rem] max-w-[calc(100vw-2rem)] overflow-y-auto p-2">
        <div className="border-b border-border px-2 pt-1 pb-2">
          <p className="text-sm font-semibold">Cards on your Overview</p>
          <p className="text-xs text-muted-foreground">
            {editing ? "Tick to show, untick to hide, arrows to move. Done saves it with the rest." : "Tick to show, untick to hide, arrows to move. A hidden card keeps its settings. Saved for you only."}
          </p>
          <p aria-live="polite" className="min-h-4 pt-1 text-xs">
            {status.error ? <span role="alert" className="text-danger-700">{status.error}</span> : status.saved ? <span className="text-success-700">{status.saved}</span> : null}
          </p>
        </div>
        <ul className="pt-1">
          {slots.map((key, i) => {
            const inside = isOverviewWidget(key) ? OVERVIEW_CARDS.filter((c) => c.key !== key && overviewCardChain(c.key).includes(key)) : [];
            const name = nameOf(key);
            return (
              <li key={key} className="border-b border-border/60 py-0.5 last:border-0">
                <div className="flex items-center gap-0.5">
                  {tick(key, name, 0, false)}
                  <button type="button" className={arrow} disabled={i === 0} onClick={() => change(moveOnOverview(layout, key, -1))} aria-label={`Move ${name} up`}><ArrowUp className="size-4" aria-hidden /></button>
                  <button type="button" className={arrow} disabled={i === slots.length - 1} onClick={() => change(moveOnOverview(layout, key, 1))} aria-label={`Move ${name} down`}><ArrowDown className="size-4" aria-hidden /></button>
                </div>
                {inside.map((c) => (
                  <div key={c.key} className="flex">{tick(c.key, words(c.name), overviewCardChain(c.key).length - 1, "within" in c && !overviewCardShown(layout.off, c.within))}</div>
                ))}
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** The Overview's Edit button: it opens edit mode where the page stands, without loading the page again. */
export function OverviewEditButton() {
  if (useEditing()) return null;
  return (
    <button type="button" className={buttonClass({ variant: "secondary" })} onClick={() => setEditing(true)}>
      <Pencil className="size-4" aria-hidden />
      Edit
    </button>
  );
}

const stable = (value: unknown) => JSON.stringify(value);
/** The cards inside one of the Overview's own cards, which its Configure panel shows and hides. */
const insideOf = (key: OverviewWidgetKey) => OVERVIEW_CARDS.filter((c) => c.key !== key && overviewCardChain(c.key).includes(key)).map((c) => c.key);
/**
 * What a place's body is drawn from, so the edit mode knows which bodies the
 * page sent still stand: an own card's, which of the cards inside it are off
 * and how its Configure panel sets it;
 * a widget's, the widget but its width.
 */
function bodyKey(key: OverviewSlot, layout: OverviewLayout): string {
  if (isOverviewWidget(key)) return stable([OVERVIEW_CARDS.filter((c) => c.key !== key && overviewCardChain(c.key).includes(key)).map((c) => layout.off.includes(c.key)), layout.cards?.[key] ?? {}]);
  const widget = layout.widgets.find((w) => w.id === key);
  return widget ? stable({ ...widget, w: undefined }) : "";
}

/**
 * The Overview's places, under the parts they count, and its edit mode (Corwin,
 * "an edit mode where you can drag or switch the cards... This is
 * runtime configurability";: one edit mode with the dashboards'). In
 * edit mode each card has a handle (drag it, or the arrow keys), a ⋯ with
 * Change (another card in its place: one of the Overview's own, or a
 * dashboard widget over the data we have), Rename for a widget, and a ✕; a
 * widget also has a corner to resize it. The Overview's own sections move but
 * keep the full width.
 *
 * (Corwin: "the overview edit is so slow and non optimized and
 * hangs") nothing goes to the server while editing but the one card that
 * changed: Edit opens on the page, a move or a resize is drawn here and kept
 * here, the gallery's choices are fetched once and in the background, and Done
 * saves everything once and leaves the page as it is. Cancel (or Escape) drops
 * the changes, which were never saved.
 */
export function OverviewBoard({
  layout,
  team,
  own,
  admin,
  editing: editingAtLoad,
  bodies,
  heads,
  filters,
  query,
  renderedAt,
}: {
  layout: OverviewLayout;
  team: OverviewLayout;
  own: boolean;
  admin: boolean;
  /** Whether the page was loaded in edit mode; the address decides from then on. */
  editing: boolean;
  /** Each place's body, drawn by the server. */
  bodies: Record<string, ReactNode>;
  heads: OverviewHeads;
  /** The Overview's dates and person, as dashboard filters, for the builder's preview. */
  filters: Record<string, unknown>;
  /** The page's person and dates, for drawing one card again. */
  query: Record<string, string | undefined>;
  /** When the server drew this page (its clock), to tell an old copy from Back from a fresh one. */
  renderedAt: number;
}) {
  const editing = useEditing();
  const router = useRouter();
  const confirm = useConfirm();
  // Each visit to the page starts as its address says (?edit=1 or not). Set
  // once per mount, never undone by an effect's cleanup: React runs that
  // cleanup whenever it hides the board for a moment (a card still loading
  // under a Suspense boundary), and edit mode closed under the person's hands
  // as they added a card (Corwin).
  const opened = useRef(false);
  // The cards' names in the instance's words for a lead and an opportunity (Corwin).
  const words = useRecordWords();
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    setEditing(editingAtLoad);
  }, [editingAtLoad]);
  // An old copy of the page (Back, Forward) asks for a fresh one, at once, whenever it is shown.
  useEffect(() => {
    if (renderedAt < savedAt) router.refresh();
  }, [renderedAt, router]);
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<{ error?: string; saved?: string }>({});
  // What the server holds, which the page shows outside edit mode; Done moves it on.
  const [saved, setSaved] = useState({ layout, team, own });
  // The draft, from Edit to Done or Cancel.
  const [shown, setShown] = useState(layout);
  const [reset, setReset] = useState(false);
  const [building, setBuilding] = useState<{ at: OverviewSlot | null } | null>(null);
  // The card whose Configure panel is open, and how many times Reset was pressed in it.
  const [configuring, setConfiguring] = useState<{ key: OverviewSlot; resets: number } | null>(null);
  // Who Done saves this for: an admin's choice, theirs alone until they pick Everyone (Corwin).
  const [scope, setScope] = useState<EditScope>("me");
  const [catalog, setCatalog] = useState<BuilderCatalog | null>(null);
  // Bodies drawn while editing, each with what it was drawn from.
  const [drawn, setDrawn] = useState<Record<string, { key: string; node: ReactNode }>>({});

  // A new page from the server (other dates, another person) starts again from it.
  const [from, setFrom] = useState({ layout, bodies });
  if (from.layout !== layout || from.bodies !== bodies) {
    setFrom({ layout, bodies });
    setSaved({ layout, team, own });
    setShown(layout);
    setDrawn({});
  }
  // Each Edit starts from what is saved.
  const [was, setWas] = useState(editing);
  if (was !== editing) {
    setWas(editing);
    setConfiguring(null);
    if (editing) {
      setShown(saved.layout);
      setReset(false);
      setScope("me");
      setStatus({});
    }
  }
  // A ready-made card whose title was cleared in Configure is drawn, and saved, under its own name (Corwin).
  const names = useMemo(() => Object.fromEntries((catalog?.builtins ?? []).map((b) => [b.id, b.title])), [catalog]);
  const view = editing ? withDefaultTitles(shown, names) : saved.layout;

  // The gallery's choices, fetched once, as soon as Edit opens, so Add a card opens at once.
  useEffect(() => {
    if (editing && !catalog) overviewCatalogAction().then(setCatalog, () => {});
  }, [editing, catalog]);

  // The body each place has now, and whether it is still what the place shows.
  const sentKeys = useMemo(() => Object.fromEntries(Object.keys(bodies).map((key) => [key, bodyKey(key as OverviewSlot, layout)])), [bodies, layout]);
  const bodyOf = (key: OverviewSlot) => {
    const want = bodyKey(key, view);
    if (drawn[key]?.key === want) return { node: drawn[key]!.node, fresh: true };
    if (sentKeys[key] === want) return { node: bodies[key], fresh: true };
    return { node: drawn[key]?.node ?? null, fresh: false };
  };
  // A place whose body no longer stands is drawn again, alone, a moment after its last change.
  const asked = useRef<Record<string, string>>({});
  const stale = overviewShown(view).filter((key) => !bodyOf(key).fresh);
  const staleKey = stable(stale.map((key) => [key, bodyKey(key, view)]));
  useEffect(() => {
    if (!stale.length) return;
    const timer = setTimeout(() => {
      for (const key of stale) {
        const want = bodyKey(key, view);
        if (asked.current[key] === want) continue;
        asked.current[key] = want;
        const card = isOverviewWidget(key) ? { off: view.off, cards: view.cards ?? {} } : view.widgets.find((w) => w.id === key);
        previewOverviewCardAction(key, card, query)
          .catch(() => ({ error: "The card could not be drawn. Change it again to try again.", body: undefined }))
          .then((result) => {
            // The last answer only (Corwin), set plainly: as a transition
            // it could wait on the router's own for the action and never be drawn
            // (the builder's preview stuck on "Counting…"). A body still
            // loading its code waits in the card's own Suspense boundary.
            if (asked.current[key] !== want) return;
            delete asked.current[key];
            setDrawn((all) => ({ ...all, [key]: { key: want, node: result.error ? <p role="alert" className="fx-card p-5 text-sm text-danger-700">{result.error}</p> : result.body } }));
          });
      }
    }, 150);
    return () => clearTimeout(timer);
    // ponytail: keyed on what is stale, so a drag (which changes no body) asks for nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staleKey]);

  const change = (next: OverviewLayout) => {
    setShown(next);
    setStatus({});
  };
  const place = (pick: OverviewPick, at: OverviewSlot | null, body?: ReactNode) => {
    const next = placeOnOverview(shown, pick, at);
    change(next);
    // The builder's own preview stands in until the card is drawn with the Overview's clock.
    const added = next.order.find((key) => !shown.order.includes(key));
    if (added && body) setDrawn((all) => ({ ...all, [added]: { key: "", node: body } }));
  };
  const nameOf = (key: OverviewSlot) =>
    isOverviewWidget(key) ? (view.cards?.[key]?.title ?? words(OVERVIEW_CARDS.find((c) => c.key === key)!.name)) : (view.widgets.find((w) => w.id === key)?.title ?? key);
  const setCard = (key: OverviewWidgetKey, patch: Partial<OverviewCardConfig>) =>
    change({ ...shown, cards: { ...shown.cards, [key]: { ...shown.cards?.[key], ...patch } } });

  /** What Reset this card puts back: an own card as it comes, with the team's choice of the cards inside; a ready-made card's own settings; any other card as it was when Edit opened. */
  const resetOf = (key: OverviewSlot): OverviewLayout | null => {
    if (isOverviewWidget(key)) {
      const inside = insideOf(key);
      const cards = { ...shown.cards };
      delete cards[key];
      const within = (k: OverviewOff) => (inside as OverviewOff[]).includes(k);
      return { ...shown, cards, off: [...shown.off.filter((k) => !within(k)), ...saved.team.off.filter(within)] };
    }
    const widget = shown.widgets.find((w) => w.id === key);
    const builtin = widget?.kind === "builtin" ? catalog?.builtins.find((b) => b.id === widget.config.builtin) : undefined;
    const back = builtin ? ({ ...widget, title: builtin.title, config: { builtin: builtin.id } } as Widget) : saved.layout.widgets.find((w) => w.id === key);
    return back ? { ...shown, widgets: shown.widgets.map((w) => (w.id === key ? back : w)) } : null;
  };
  const canReset = (key: OverviewSlot) => {
    const back = resetOf(key);
    return back !== null && stable(back) !== stable(shown);
  };
  /** Duplicate card: a widget's copy beside it, to change from there. */
  const duplicate = (key: OverviewSlot) => {
    const widget = shown.widgets.find((w) => w.id === key);
    if (!widget) return;
    const id = nextWidgetId([...shown.widgets.map((w) => w.id), ...shown.order]) as OverviewSlot;
    const order = [...shown.order];
    order.splice(order.indexOf(key) + 1, 0, id);
    change({ ...shown, order, widgets: [...shown.widgets, { ...widget, id, title: `${widget.title} (copy)`.slice(0, 80) } as Widget] });
    // The copy's body is the card's until it is drawn as itself.
    const body = bodyOf(key).node;
    if (body) setDrawn((all) => ({ ...all, [id]: { key: "", node: body } }));
    setConfiguring({ key: id, resets: 0 });
  };
  const setWidget = (key: OverviewSlot, patch: Partial<Pick<Widget, "title" | "w">>) =>
    change({ ...shown, widgets: shown.widgets.map((w) => (w.id === key ? ({ ...w, ...patch } as Widget) : w)) });

  const sortable = useSortable({
    items: overviewShown(view),
    keyOf: (key) => key,
    labelOf: nameOf,
    grid: true,
    onChange: (next) => change({ ...shown, order: reorderOverview(shown, next) }),
  });
  // The parts follow a card while it is dragged, so it always sits under what it counts.
  const runs = overviewRuns({ ...view, order: reorderOverview(view, sortable.items) });

  const cancel = () => setEditing(false);

  /**
   * Done: one save for everything. For Everyone, the team's starting layout is
   * these cards, and the admin follows it unless they have report cards of their own.
   */
  const done = () => {
    const final = withDefaultTitles(shown, names);
    const inputs = overviewDoneSaves(final, saved.layout, saved.team, reset, scope);
    if (!inputs) return setEditing(false);
    const teamNow = teamLayoutFrom(final);
    start(async () => {
      // A refusal or a lost connection keeps edit mode and every change, to try Done again.
      const result = await saveOverviewLayoutAction(inputs).catch(() => ({ error: "Could not reach Fennec. Your changes are still here: press Done to try again.", at: undefined }));
      if (result.error) return setStatus({ error: result.error });
      savedAt = Math.max(savedAt, result.at ?? 0);
      const ownNow = scope === "everyone" ? teamNow.keepOwn : !inputs[0]!.reset;
      setSaved({ layout: final, team: scope === "everyone" ? { ...saved.team, order: overviewOrder(teamNow.order), off: teamNow.off, cards: teamNow.cards } : saved.team, own: ownNow });
      setEditing(false);
      toast("Saved", { tone: "success" });
    });
  };
  const dirty = stable(shown) !== stable(saved.layout) || reset;

  /**
   * The Cards menu outside edit mode: shown at once, saved for this person, and
   * only a card shown again is drawn (the stale bodies below). A refusal puts
   * the page back as it was.
   */
  const [quickStatus, setQuickStatus] = useState<{ error?: string; saved?: string }>({});
  const quick = (next: OverviewLayout) => {
    const before = saved;
    setSaved({ ...saved, layout: next, own: true });
    setQuickStatus({});
    start(async () => {
      const result = await saveOverviewLayoutAction({ order: next.order, off: next.off }).catch(() => ({ error: "Could not reach Fennec. Try again.", at: undefined }));
      if (result.error) {
        setSaved(before);
        return setQuickStatus({ error: result.error });
      }
      savedAt = Math.max(savedAt, result.at ?? 0);
      setQuickStatus({ saved: "Saved, for you only" });
    });
  };
  // ponytail: republished on every render the board makes; the menu is one small list.
  useEffect(() => {
    publishCards({ layout: view, nameOf, change: editing ? change : quick, editing, status: editing ? status : quickStatus });
  });
  useEffect(() => () => publishCards(null), []);

  const tick = (key: OverviewCardKey, on: boolean) => change({ ...shown, off: on ? shown.off.filter((k) => k !== key) : [...shown.off, key] });

  /** A card's ⋯: Change, then the cards inside it to show or hide. */
  const actionsOf = (key: OverviewSlot): CardAction[] => {
    const inside = isOverviewWidget(key) ? OVERVIEW_CARDS.filter((c) => c.key !== key && overviewCardChain(c.key).includes(key)) : [];
    return [
      { label: "Configure", icon: <Settings2 className="size-4" aria-hidden />, onSelect: () => setConfiguring({ key, resets: 0 }) },
      { label: "Change", icon: <ArrowLeftRight className="size-4" aria-hidden />, onSelect: () => setBuilding({ at: key }) },
      ...(isOverviewWidget(key) ? [] : [
        { label: "Duplicate card", icon: <Copy className="size-4" aria-hidden />, onSelect: () => duplicate(key) },
        // Remove drops a report card; Hide keeps it as it is set, for the Cards menu to show again.
        { label: "Hide card", icon: <EyeOff className="size-4" aria-hidden />, onSelect: () => { if (configuring?.key === key) setConfiguring(null); change(hideOnOverview(shown, key as OverviewOff, true)); } },
      ]),
      { label: "Reset this card", icon: <RotateCcw className="size-4" aria-hidden />, disabled: !canReset(key), onSelect: () => change(resetOf(key)!) },
      ...inside.map((card) => {
        const on = !shown.off.includes(card.key);
        const parentOff = "within" in card && !overviewCardShown(shown.off, card.within);
        return { label: words(on ? `Hide ${card.name}` : `Show ${card.name}`), disabled: parentOff || pending, onSelect: () => tick(card.key, !on) };
      }),
    ];
  };

  const card = (key: OverviewSlot) => {
    const widget = view.widgets.find((w) => w.id === key);
    const { node, fresh } = bodyOf(key);
    const skeleton = widget ? <OverviewWidgetSkeleton widget={widget} /> : <Skeleton height={160} />;
    return (
      <EditCard
        key={key}
        id={key}
        name={nameOf(key)}
        editing={editing}
        sort={sortable}
        disabled={pending}
        // The Overview's own sections are always the full row; a widget is as wide as it was made.
        span={(w) => (widget ? overviewSpanOf(w) : overviewSpan(key, view.widgets))}
        width={widget?.w}
        onWidth={widget ? (w) => setWidget(key, { w }) : undefined}
        onRename={widget ? (title) => setWidget(key, { title }) : isOverviewWidget(key) && OVERVIEW_CARD_OPTIONS[key].title ? (title) => setCard(key, { title }) : undefined}
        className={configuring?.key === key ? "ring-2 ring-[var(--fx-accent)] ring-offset-4" : undefined}
        actions={actionsOf(key)}
        onRemove={() => {
          if (configuring?.key === key) setConfiguring(null);
          change(removeFromOverview(shown, key));
        }}
      >
        {/* While its new body is drawn the card keeps its last one, dimmed under a spinner; a body
            whose code is still loading waits in its own boundary, never above the page. */}
        <div data-overview-place={key} aria-busy={!fresh || undefined} className="relative">
          <div className={fresh ? undefined : "opacity-60 transition-opacity"}>
            <Suspense fallback={skeleton}>{node ?? skeleton}</Suspense>
          </div>
          {!fresh && node ? (
            // At the foot: the card's edit chrome holds the band above it.
            <span role="status" className="absolute right-3 bottom-3 inline-flex items-center gap-1.5 rounded-full bg-card px-2 py-1 text-xs text-muted-foreground shadow-sm">
              <Loader2 aria-hidden className="size-3.5 animate-spin" />
              Counting…
            </span>
          ) : null}
        </div>
        <div data-overview-drag-name="" aria-hidden className="absolute inset-x-0 top-10 bottom-0 place-items-center rounded-2xl bg-[var(--fx-surface)] text-sm font-semibold text-muted-foreground">{nameOf(key)}</div>
      </EditCard>
    );
  };

  return (
    <>
      {editing ? (
        <EditBar
          what="your Overview"
          scope={admin ? { value: scope, onChange: setScope, hint: scope === "everyone" ? "The team's starting Overview: these cards, in this order, set as they are. Report cards stay yours." : undefined } : null}
          onCancel={cancel}
          onDone={done}
          pending={pending}
          status={status}
        >
          {saved.own || reset ? (
            <button
              type="button"
              className={buttonClass({ variant: "ghost", size: "sm" })}
              disabled={pending || reset}
              onClick={() => {
                change(saved.team);
                setReset(true);
                setStatus({ saved: "The team's layout. Done keeps it." });
              }}
            >
              Reset to the team's
            </button>
          ) : null}
        </EditBar>
      ) : null}
      {/* One grid for every place, each part's heading a full row of it: a card
          dragged under another heading keeps its parent, so React moves it rather
          than drawing it again (Corwin: dragging "hangs"). */}
      <div
        className={`grid grid-cols-12 items-start gap-x-4 gap-y-4 ${configuring ? "lg:mr-[27rem]" : ""}`}
        // A card's links still work in edit mode; one that would leave unsaved changes asks first.
        onClickCapture={(event) => {
          const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
          if (!editing || !dirty || !link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          event.stopPropagation();
          const href = link.getAttribute("href")!;
          void confirm({ title: "Leave without saving?", message: "Your changes to the Overview are not saved yet. Done on the edit bar saves them.", confirmLabel: "Leave" }).then((yes) => yes && router.push(href));
        }}
      >
        {runs.flatMap((run) => [
          ...(run.part
            ? [
                <div key={`head-${run.id}`} className="col-span-12 mt-1 space-y-4 first:mt-0">
                  {run.part === "To date" ? (
                    // The part's name with what it counts beside it, on one line (Dorian: the head took "too much vertical space for nothing").
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-border pb-2">
                      <h2 id={run.id} className="text-xl font-semibold tracking-tight">To date</h2>
                      {heads.toDate}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border pb-2" data-overview-period>
                      <div className="flex min-w-0 flex-1 basis-80 flex-wrap items-center gap-x-3 gap-y-0.5">
                        <h2 id={run.id} className="text-xl font-semibold tracking-tight">In these dates</h2>
                        {heads.dates}
                      </div>
                      {run.nth === 0 ? heads.controls : null}
                    </div>
                  )}
                  {run.part === "In these dates" && run.nth === 0 ? heads.below : null}
                </div>,
              ]
            : []),
          ...run.keys.map(card),
        ])}
      </div>
      {!runs.length && !editing ? <p className="fx-card p-6 text-sm text-muted-foreground">Nothing on your Overview. Edit adds cards back.</p> : null}
      {editing ? <AddCardTile className="min-h-20 w-full" disabled={pending} onAdd={() => setBuilding({ at: null })} /> : null}
      {sortable.announcer}
      {editing && configuring && overviewShown(shown).includes(configuring.key) ? (
        <Suspense fallback={null}><OverviewConfigure
          slot={configuring.key}
          name={nameOf(configuring.key)}
          layout={shown}
          catalog={catalog}
          onChange={change}
          onClose={() => setConfiguring(null)}
          canReset={canReset(configuring.key)}
          resets={configuring.resets}
          onReset={() => {
            change(resetOf(configuring.key)!);
            setConfiguring({ ...configuring, resets: configuring.resets + 1 });
          }}
          onDuplicate={isOverviewWidget(configuring.key) ? undefined : () => duplicate(configuring.key)}
        /></Suspense>
      ) : null}
      {building && !catalog ? <p role="status" className="fx-card p-4 text-sm text-muted-foreground">Loading the cards…</p> : null}
      {/* Its preview is drawn by the server and may still be loading as it closes: it waits in its own boundary. */}
      {catalog ? (
        <Suspense fallback={null}><WidgetBuilder
          dashboardId={null}
          catalog={catalog}
          filters={filters}
          full={false}
          shown={building !== null}
          onShownChange={(open) => !open && setBuilding(null)}
          title={building?.at ? `Change ${nameOf(building.at)}` : "Add a card"}
          // The Overview's own cards that are off, offered first.
          cards={OVERVIEW_WIDGETS.filter((key) => !overviewCardShown(shown.off, key)).map((key) => {
            const c = OVERVIEW_CARDS.find((x) => x.key === key)!;
            return { key, title: words(c.name), description: words(c.line) };
          })}
          onAdd={(draft, body) =>
            place(isPageCardDraft(draft) ? { card: draft.config.card as OverviewWidgetKey } : { widget: draft as unknown as DraftWidget }, building?.at ?? null, body)
          }
        /></Suspense>
      ) : null}
    </>
  );
}

/**
 * "Reset to the team's" outside edit mode (Corwin): shown to anyone whose
 * Overview is their own, so a rep can always go back to what the team sees.
 */
export function ResetOverviewButton() {
  const editing = useEditing();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  if (editing) return null;
  return (
    <button
      type="button"
      className={buttonClass({ variant: "ghost" })}
      disabled={pending}
      title={error ?? "Your Overview is your own. This puts back the team's."}
      onClick={() => {
        // ponytail: the whole page loaded again. After a long run of edits on a
        // phone, router.refresh() was seen to fetch the team's Overview and never
        // draw it (not pinned down), the button left as if nothing
        // happened. Every card changes here anyway; go back to refresh() once that is found.
        setPending(true);
        saveOverviewLayoutAction({ reset: true }).then(
          (result) => (result.error ? (setError(result.error), setPending(false)) : window.location.reload()),
          () => (setError("Could not reach Fennec. Try again."), setPending(false)),
        );
      }}
    >
      Reset to the team's
    </button>
  );
}
