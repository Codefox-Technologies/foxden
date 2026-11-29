"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { type FilterFacet } from "@/packages/brand/react/Filter";
import { AsOf } from "@/components/LocalTime";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Button } from "@/packages/brand/react/controls";
import { readChoice, writeChoice } from "@/packages/brand/react/storage";
import { ClockIcon, CloseIcon, FitIcon, ZoomInIcon, ZoomOutIcon } from "@/components/icons";
import type { SuitePayload } from "@/lib/graph/payload";
import { pageSpread, spreadWords } from "@/lib/pages/spread";
import type { GraphCanvas } from "./canvas";
import type { OrbitCanvas } from "./orbit";
import { useGraph, useSuite } from "./data";
import { GraphList } from "./GraphList";
import { usePreview } from "@/components/preview/PreviewProvider";
import { GraphQuery } from "./GraphQuery";
import { resolveQuery } from "./query";
import { fromParams, toParams } from "./url-state";
import { PathPanel } from "./PathPanel";
import { pathMask, type PathAnswer } from "./path";
import { TendPanel } from "./TendPanel";
import { GraphView } from "./GraphView";
import { describeFocus, describeNeighbour, neighboursOf, startingPage, stepCursor } from "./keyboard";
import { Inspector } from "./Inspector";
import { LENSES, LENS_HELP, LENS_NAMES, peel, resolveKey, togglePin, type GraphAction, type Lens } from "./keymap";
import { LensBar, ViewBar, type View, AsListDoor } from "./LensBar";
import { supports3d } from "./webgl";
import { Tray } from "./Tray";
import { layoutSuite, type Positions } from "./layout";
import { appOpenKey, colouring, cut, itemKey, itemTitle, matches, recordItem, recordOf, timeSpan, visible, visibleRecords, withoutKeyed, withoutKeyedRecords, withSuite, type ColourBy, type Filters, type GraphModel } from "./model";
import { FormSwatch, INSTRUMENT_LOOK, LegendSwatch } from "./look";
import { buildScene, unitKey } from "./scene";
import { TimeControl } from "./TimeControl";

/**
 * The whole graph (design §7.4): every page the reader can open, across every space, as a map of the
 * tree with its links drawn across it. Filter by space, branch, kind, author and tag; colour the marks by
 * space, kind or author; find a page and fly to it; point at a page to light its neighbourhood and read why
 * each link is there; replay the graph growing from its version history; see where agents write.
 * Past `clusterAt` pages, branches fold into clusters a click opens. The keyboard walks it (focus a
 * page, step along its links, open it), 3D is the same map lifted into globes to turn in the hand
 * (`orbit.ts`), and List is the same graph as text.
 *
 * A page opens beside the map rather than instead of it, in the app's side panel (components/preview):
 * Open page, a linked page on the card, a second click on a focused page and O all read it in a column the
 * map shrinks to make room for, still live; a click on another page while it is open reads that one.
 *
 * The records pages link to in Fennec, Arctic and Corsac (phase 4, §7.6) come in their own request after the
 * graph (`useSuite`), each one the product let this reader see: a disc per product at the map's edge, its
 * records in the canvas's neutral with the product's mark, threads from the pages that link them. A click
 * opens a record's card and a second click its product; the Suite facet, the time control (a record arrives
 * with its first link), the keyboard, the List and the tray all count them.
 *
 * It has no header band: the stage is the screen. The query capsule (find a page, narrow, Filter) and its scope
 * sentence sit top left, the lenses top centre, 3D / Map / List top right with the zoom stack under them.
 * Home's figures link here, each filtered to what it counts: the list of
 * links (`view=list`), what changed this week (`changed=week`) and what agents first wrote this week (`agents=week`).
 */
const KIND_NAMES = ["Docs", "Files", "Interactive pages"];
const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const WEEK = 7 * 24 * 3600;

/** What the address may open the graph on: a space, a page in focus, the list, and Home's figures' filters. */
export interface GraphOpening {
  focus?: string;
  space?: string;
  view?: string;
  changed?: string;
  agents?: string;
}

export function GraphScreen({ clusterAt, ...opening }: { clusterAt: number } & GraphOpening) {
  const { graph, failed } = useGraph();
  const suite = useSuite();
  if (failed || !graph || !graph.model.n)
    return (
      <div className="lib-graph-screen">
        <h1 className="fx-sr-only">Graph</h1>
        {failed ? (
          <div className="lib-graph-empty"><EmptyState bare moment="error" title="The graph did not load" hint="Nothing is lost. Try again in a moment." action={<a className="fx-btn" href="/graph">Try again</a>} /></div>
        ) : !graph ? (
          <div className="lib-graph-frame lib-graph-loading" aria-busy="true" aria-label="Loading the graph" />
        ) : (
          <div className="lib-graph-empty"><EmptyState bare title="Nothing to map yet" hint="Every page you write becomes a point here, and every link between two pages a line. Write a page or two, link them, and the map draws itself." action={<Link className="fx-btn" href="/">Go home</Link>} /></div>
        )}
      </div>
    );
  return <GraphScreenLoaded model={graph.model} positions={graph.positions} suite={suite} clusterAt={clusterAt} {...opening} />;
}

/** The head of a lens panel: its name, and the way out (Esc does the same). It stays in view as the panel scrolls. */
function PanelBar({ title, note, onClose }: { title: string; note?: string; onClose: () => void }) {
  return (
    <div className="lib-graph-card-bar">
      <div>
        <h2>{title}</h2>
        {note && <p>{note}</p>}
      </div>
      <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label={`Close ${title}`} title="Close (Esc)" onClick={onClose}>
        <CloseIcon size={15} />
      </button>
    </div>
  );
}

const openRecord = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

/** The screen over a graph already in hand: the real one above, or the lab's synthetic one (`/lab/graph`), with its suite layer once it has come. */
export function GraphScreenLoaded({
  model: pages,
  positions: pagePositions,
  suite,
  clusterAt,
  focus,
  space,
  view: openView,
  changed,
  agents,
}: {
  model: GraphModel;
  positions: Positions;
  suite?: SuitePayload | null;
  clusterAt: number;
  /** Kept for callers that still pass it: the screen has no head to rise now. */
  arrived?: boolean;
} & GraphOpening) {
  // The records join a graph already laid out: no page moves when they come.
  const model = useMemo(() => withSuite(pages, suite), [pages, suite]);
  const positions = useMemo(() => layoutSuite(model, pagePositions), [model, pagePositions]);
  const { nodes, spaces, authors, tags } = model.payload;
  const indexOf = useMemo(() => new Map(nodes.id.map((id, i) => [id, i])), [nodes]);
  const recordIndex = useMemo(() => new Map((model.suite?.payload.records.key ?? []).map((k, r) => [`record:${k}`, r])), [model]);
  /** A drawn key's item: a page's index, or a record's. */
  const itemOf = useCallback((key: string) => (key.startsWith("record:") ? (recordIndex.has(key) ? recordItem(model, recordIndex.get(key)!) : undefined) : indexOf.get(key)), [recordIndex, indexOf, model]);

  // Colour is the space (one meaning per channel). The kind and author colourings stay in `colouring`; the
  // top bar no longer offers them.
  const colourBy: ColourBy = "space";
  const [dust, setDust] = useState(() => readChoice("library:graph-unlinked", ["shown", "tray"]) !== "tray");
  // The key's rows are switches: what is switched off leaves the map (withoutKeyed).
  const [keyOff, setKeyOff] = useState<ReadonlySet<string>>(() => new Set());
  const toggleKey = (k: string) =>
    setKeyOff((was) => {
      const next = new Set(was);
      if (!next.delete(k)) next.add(k);
      return next;
    });
  // The address may open the list or the 3D view (Home's figures open the list); else the view this browser chose last.
  // 3D is the default where WebGL2 is; the map where it is not. A saved choice of 3D yields to a browser without it.
  const has3d = useMemo(() => supports3d(), []);
  const [view, setView] = useState<View>(() => {
    const asked = openView === "list" || openView === "3d" || openView === "map" ? openView : readChoice("library:graph-view", ["map", "3d", "list"]);
    const pick = asked ?? (has3d ? "3d" : "map");
    return pick === "3d" && !has3d ? "map" : pick;
  });
  const [values, setValues] = useState<Record<string, string>>(() => {
    const s = space ? spaces.findIndex((x) => x.slug === space) : -1;
    const out: Record<string, string> = {};
    if (s >= 0) out.space = String(s);
    if (changed === "week") out.changed = "week";
    if (agents === "yes" || agents === "week") out.agents = agents;
    return out;
  });
  const [at, setAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [selected, setSelected] = useState<number | null>(() => (focus ? (indexOf.get(focus) ?? null) : null));
  const [fly, setFly] = useState(!!focus);
  const [hovered, setHovered] = useState<string | null>(null);
  const [cursor, setCursor] = useState(-1);
  const [trail, setTrail] = useState<number[]>([]);
  /** The lens: what the map emphasises. Keys 1 to 5. */
  const [lens, setLens] = useState<Lens>(() => (focus && indexOf.has(focus) ? "focus" : "atlas"));
  /** Items pinned with P, at most two; two are a path. INTEGRATION(path): the Path panel reads these. */
  const [pins, setPins] = useState<number[]>([]);
  /** The query bar's text (`query.ts`): its matches are lit and the rest recedes, or with H the rest is hidden. */
  const [query, setQuery] = useState("");
  const [isolate, setIsolate] = useState(false);
  const [pathAnswer, setPathAnswer] = useState<PathAnswer | null>(null);
  const [tray, setTray] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [keyOpen, setKeyOpen] = useState(false);
  const preview = usePreview();
  const router = useRouter();
  const screen = useRef<HTMLDivElement>(null);
  const canvas = useRef<GraphCanvas | OrbitCanvas | null>(null);
  /** The card drawn at the cube (3D), and the renderer once it is up: the card follows the page held. */
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [renderer, setRenderer] = useState<GraphCanvas | OrbitCanvas | null>(null);
  // How much of the stage's right the page panel covers: its width as the reader has dragged it, and the gap round it. Read once the
  // drag has rested, so the camera follows a settled width rather than every pixel of one.
  const [panelWidth, setPanelWidth] = useState(0);
  useEffect(() => {
    if (!preview.pageId) return setPanelWidth(0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const panel = () => document.querySelector<HTMLElement>(".lib-preview-panel:not([data-leaving])");
    const read = () => setPanelWidth(window.matchMedia("(min-width: 900px)").matches ? (panel()?.offsetWidth ?? 0) : 0);
    const el = panel();
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(read, 160);
    });
    if (el) observer.observe(el);
    read();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [preview.pageId]);
  const reserve = panelWidth ? panelWidth + 24 : 0;
  useEffect(() => {
    if (renderer && "setAnchor" in renderer) renderer.setAnchor(anchorEl, reserve);
  }, [renderer, anchorEl, reserve]);

  const filters = useMemo<Filters>(() => {
    const num = (k: string) => (values[k] ? Number(values[k]) : undefined);
    // "This week" is the week up to when the graph was read, as Home's figures count it.
    const week = model.payload.at - WEEK;
    return {
      space: num("space"),
      branch: num("branch"),
      kind: num("kind"),
      author: num("author"),
      tag: num("tag"),
      agents: values.agents === "yes",
      agentsSince: values.agents === "week" ? week : undefined,
      changedSince: values.changed === "week" ? week : undefined,
      suite: num("suite"),
    };
  }, [values, model]);
  const resolved = useMemo(() => resolveQuery(model, query), [model, query]);
  const queried = useMemo<Filters>(() => ({ ...filters, ...resolved.filters }), [filters, resolved]);
  const hasQuery = resolved.tokens.some((t) => t.valid);
  const colours = useMemo(() => colouring(model, colourBy), [model, colourBy]);
  // The forms (and the records' gem) are named in the key only in 3D, so outside it their switches are not held.
  const keyOffHere = useMemo<ReadonlySet<string>>(
    () => (view === "3d" ? keyOff : new Set([...keyOff].filter((k) => !k.startsWith("kind:") && k !== "records"))),
    [keyOff, view],
  );
  const shown = useMemo(
    () => withoutKeyed(model, visible(model, isolate && hasQuery ? queried : filters), colours, colourBy, keyOffHere),
    [model, filters, queried, isolate, hasQuery, colours, colourBy, keyOffHere],
  );
  const lit = useMemo(() => (hasQuery ? matches(model, queried) : null), [model, queried, hasQuery]);
  const litCount = useMemo(() => {
    if (!lit) return model.n;
    let n = 0;
    for (let i = 0; i < lit.length; i++) if (lit[i] && shown[i]) n++;
    return n;
  }, [lit, shown, model.n]);
  const records = useMemo(() => withoutKeyedRecords(model, visibleRecords(model, shown, filters), keyOffHere), [model, shown, filters, keyOffHere]);

  // A page picked while it is folded into a cluster opens every cluster around it.
  const units = useMemo(() => cut(model, shown, { clusterAt, budget: 1500, open, records }), [model, shown, clusterAt, open, records]);
  const typedOn = !keyOff.has("typed");
  const scene = useMemo(
    () => buildScene(model, positions, { colouring: colours, shown, units, dust, records, typed: typedOn }),
    [model, positions, colours, shown, units, dust, records, typedOn],
  );
  const drawnPages = useMemo(() => new Set(units.flatMap((u) => (u.kind === "page" ? [u.node] : []))), [units]);
  const drawnRecords = useMemo(() => new Set(units.flatMap((u) => (u.kind === "record" ? [u.record] : []))), [units]);

  const span = useMemo(() => timeSpan(model), [model]);
  const fresh = playing ? (span.to - span.from) / 30 : 0;

  // Counts of what is in view: pages and the spaces that hold them (as Home's band counts them, lib/pages/spread.ts),
  // and the links between them.
  const stats = useMemo(() => {
    const perSpace = new Map<number, number>();
    for (let i = 0; i < model.n; i++) if (shown[i] && (at === null || nodes.born[i]! <= at)) perSpace.set(nodes.space[i]!, (perSpace.get(nodes.space[i]!) ?? 0) + 1);
    const { pages, spaces } = pageSpread(perSpace.values());
    const links = model.pairs.filter((p) => shown[p.a] && shown[p.b] && (at === null || p.since <= at)).length;
    let agents = 0;
    for (let i = 0; i < model.n; i++) if (shown[i] && nodes.aiAt[i]! > 0 && (at === null || nodes.aiAt[i]! <= at)) agents++;
    // A record counts from its first link from a page in view.
    const linkedRecords = new Set<number>();
    for (const p of model.suite?.pairs ?? []) if (shown[p.page] && records[p.record] && (at === null || p.since <= at)) linkedRecords.add(p.record);
    return { pages, links, spaces, agents, records: linkedRecords.size };
  }, [model, shown, nodes, at, records]);

  // Find, then Enter: words that light one page bring it into view, as picking it from the list does (
  // the map dimmed to "1 of 60" and left the one match wherever it was). Read once the new query has lit its matches.
  const goToMatch = useRef(false);
  const select = useCallback(
    (i: number | null, how: { fly?: boolean; announce?: boolean } = {}) => {
      const r = i === null ? -1 : recordOf(model, i);
      if (r >= 0 && !drawnRecords.has(r)) {
        // A record folded into its product's disc opens it.
        setOpen((was) => new Set(was).add(appOpenKey(model.suite!.payload.records.app[r]!)));
      } else if (i !== null && r < 0 && !drawnPages.has(i)) {
        // Open the clusters it is folded into: its space and every branch above it.
        setOpen((was) => {
          const next = new Set(was);
          next.add(-1 - nodes.space[i]!);
          for (let p = nodes.parent[i]!; p >= 0; p = nodes.parent[p]!) next.add(p);
          return next;
        });
      }
      setSelected(i);
      // A pick is the Focus lens; letting go of it from there is back to the Atlas.
      setLens((l) => (i !== null && l === "atlas" ? "focus" : i === null && l === "focus" ? "atlas" : l));
      setFly(!!how.fly);
      setCursor(-1);
      if (i !== null && how.announce !== false) setAnnounce(describeFocus(model, i, shown, records));
      // While a page is read beside the map, picking another page reads that one.
      if (i !== null && r < 0 && preview.pageId && preview.pageId !== nodes.id[i]) preview.open(nodes.id[i]!);
      const url = new URL(window.location.href);
      // The address names a page in focus; a record is the product's to name.
      if (i === null || r >= 0) url.searchParams.delete("focus");
      else url.searchParams.set("focus", nodes.id[i]!);
      window.history.replaceState(window.history.state, "", url);
    },
    [drawnPages, drawnRecords, nodes, model, shown, records, preview],
  );

  useEffect(() => {
    if (!goToMatch.current || !lit) return;
    goToMatch.current = false;
    if (litCount !== 1) return;
    for (let i = 0; i < lit.length; i++) if (lit[i] && shown[i]) return void select(i, { fly: true });
  }, [lit, litCount]); // eslint-disable-line react-hooks/exhaustive-deps

  // A page the panel moves to (a link in it, a crumb) is the map's focus too, when the map draws it.
  useEffect(() => {
    const i = preview.pageId ? indexOf.get(preview.pageId) : undefined;
    if (i !== undefined && i !== selected) select(i, { fly: true });
    // Only a new page in the panel moves the map; the map's own picks already agree with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview.pageId]);

  /** Focuses a page and reads it beside the map: a linked page on a card, a crumb or a page inside the one being read. */
  const readPage = useCallback(
    (i: number) => {
      select(i, { fly: true });
      if (recordOf(model, i) < 0) preview.open(nodes.id[i]!);
    },
    [select, model, nodes, preview],
  );

  const neighbours = useMemo(() => (selected === null ? [] : neighboursOf(model, selected, shown, records)), [model, selected, shown, records]);

  /** Opens an item: a page beside the map, a record in its product, in a tab of its own. */
  const openItem = (i: number) => {
    const r = recordOf(model, i);
    if (r >= 0) openRecord(model.suite!.payload.records.url[r]!);
    else preview.open(nodes.id[i]!);
  };

  const onClick = (key: string) => {
    if (key.startsWith("space:") || key.startsWith("branch:") || key.startsWith("app:")) {
      const u = units.find((x) => unitKey(model, x) === key);
      if (!u || u.kind === "page" || u.kind === "record") return;
      setOpen((was) => new Set(was).add(u.kind === "space" ? -1 - u.space : u.kind === "app" ? appOpenKey(u.app) : u.node));
      return;
    }
    const i = itemOf(key);
    if (i === undefined) return;
    // One click is enough: a page is held, flown to and read beside the map; a record is held, and a second click opens its product.
    if (recordOf(model, i) >= 0) {
      if (selected === i) openItem(i);
      else {
        setTrail([]);
        select(i, { fly: true });
      }
      return;
    }
    if (selected !== i) {
      setTrail([]);
      select(i, { fly: true });
    }
    preview.open(nodes.id[i]!);
  };

  const chooseLens = useCallback(
    (next: Lens) => {
      setLens(next);
      if (next !== "tend") setTray(false);
      if (next !== "replay") {
        setAt(null);
        setPlaying(false);
      }
      // The overview is everything: it lets go of the page held and shows the whole graph again.
      if (next === "atlas") {
        if (selected !== null) select(null, { announce: false });
        requestAnimationFrame(() => void canvas.current?.zoom(0));
      }
      if (next === "focus" && selected === null) {
        const start = startingPage(model, shown);
        if (start !== null) select(start, { fly: true });
      }
      setAnnounce(`${LENS_NAMES[next]}. ${LENS_HELP[next]}`);
    },
    [model, shown, selected, select],
  );

  /** The pinned pages' ids, for the Path lens (a pinned record has no path through pages). */
  const pinnedPages = useMemo(() => pins.filter((i) => recordOf(model, i) < 0).map((i) => nodes.id[i]!), [pins, model, nodes]);
  /** A page named by a panel (Path, Tend): focus it where it is, without leaving that lens. */
  const focusPage = useCallback(
    (id: string) => {
      const i = indexOf.get(id);
      if (i !== undefined) select(i, { fly: true });
    },
    [indexOf, select],
  );

  // What the canvas lights beyond the focus: the path in the Path lens, else the query's matches; and the pins.
  const litKeys = useMemo(() => {
    if (lens === "path" && pathAnswer?.found) {
      const mask = pathMask(model, pathAnswer).nodes;
      const keys: string[] = [];
      for (let i = 0; i < mask.length; i++) if (mask[i]) keys.push(nodes.id[i]!);
      return keys;
    }
    if (!lit) return null;
    const keys: string[] = [];
    for (let i = 0; i < lit.length; i++) if (lit[i]) keys.push(nodes.id[i]!);
    return keys;
  }, [lens, pathAnswer, lit, model, nodes]);
  const pinKeys = useMemo(() => pins.map((i) => itemKey(model, i)), [pins, model]);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !("setQueryMatchKeys" in c)) return;
    void c.setQueryMatchKeys(litKeys);
    void c.setPinKeys(pinKeys);
  });

  // The lens, the query and the pins live in the address (`url-state.ts`), so a view is a link; the focus is
  // written where it is chosen (`select`). Read once on arrival, then kept in step.
  const urlRead = useRef(false);
  useEffect(() => {
    const was = fromParams(window.location.search);
    if (was.q) setQuery(was.q);
    if (was.lens !== "atlas") setLens(was.lens);
    const pinned = was.pins.map((id) => indexOf.get(id)).filter((i): i is number => i !== undefined);
    if (pinned.length) setPins(pinned.slice(0, 2));
    urlRead.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!urlRead.current) return;
    const url = new URL(window.location.href);
    const was = fromParams(url.searchParams);
    const params = toParams({ ...was, lens, q: query, pins: pins.map((i) => nodes.id[i]!).filter(Boolean) }, url.searchParams);
    const next = `${url.pathname}${params.toString() ? `?${params}` : ""}${url.hash}`;
    if (next !== `${url.pathname}${url.search}${url.hash}`) window.history.replaceState(window.history.state, "", next);
  }, [lens, query, pins, nodes]);

  /** The focused page chosen as an end of a connection (the card's and the panel's button; P is the key). Two chosen open the answer. */
  const choose = () => {
    if (selected === null || recordOf(model, selected) >= 0) return;
    const next = pins.includes(selected) ? pins : togglePin(pins, selected);
    setPins(next);
    if (lens !== "path") chooseLens("path");
    setAnnounce(next.length === 2 ? "Two pages chosen." : `${nodes.title[selected]} chosen. Click a second page, then choose it.`);
  };

  /** Back from Path, Tend or the time control to the map: the focus lens if a page is held, else the atlas. */
  const leaveLens = () => chooseLens(selected === null ? "atlas" : "focus");

  /** Esc takes one layer away: the panel, then the pins, then the focus, then the query. */
  const escape = () => {
    const layer = peel({ panel: !!preview.pageId, lens: lens === "path" || lens === "tend" || lens === "replay", pins: pins.length, focus: selected !== null, query: query !== "" });
    if (layer === "panel") preview.close();
    else if (layer === "lens") leaveLens();
    else if (layer === "pins") {
      setPins([]);
      setAnnounce("Pins cleared.");
    } else if (layer === "focus") {
      select(null);
      setTrail([]);
      setAnnounce("Nothing focused.");
    }
    else if (layer === "query") {
      setQuery("");
      setIsolate(false);
      setAnnounce("Query cleared.");
    }
  };

  const act = (action: GraphAction) => {
    const start = () => {
      const first = startingPage(model, shown);
      if (first !== null) select(first, { fly: true });
    };
    switch (action.type) {
      case "lens":
        return chooseLens(action.lens);
      case "walk": {
        if (selected === null) return start();
        if (!neighbours.length) return;
        const next = stepCursor(cursor, action.step, neighbours.length);
        setCursor(next);
        return setAnnounce(describeNeighbour(model, neighbours[next]!, next, neighbours.length));
      }
      case "enter": {
        if (selected === null) return start();
        if (cursor < 0) return;
        setTrail((t) => [...t, selected]);
        return select(neighbours[cursor]!.node, { fly: true });
      }
      case "back": {
        const back = trail[trail.length - 1];
        if (back === undefined) return;
        setTrail((t) => t.slice(0, -1));
        return select(back, { fly: true });
      }
      case "preview":
        return selected === null ? start() : openItem(selected);
      case "open": {
        if (selected === null) return;
        const r = recordOf(model, selected);
        return r >= 0 ? openRecord(model.suite!.payload.records.url[r]!) : router.push(`/p/${nodes.id[selected]!}`);
      }
      case "pin": {
        if (selected === null) return setAnnounce("Focus a page first, then pin it.");
        const next = togglePin(pins, selected);
        setPins(next);
        return setAnnounce(next.length === 2 ? "Two pages pinned. Press 3 to see how they connect." : `${next.length} pinned.`);
      }
      case "isolate":
        if (!hasQuery) return setAnnounce("Type a query first; H then shows only its matches.");
        setIsolate((v) => !v);
        return setAnnounce(isolate ? "Showing everything, matches lit." : `Showing only the ${litCount.toLocaleString("en-GB")} matches.`);
      case "fit":
      case "reset":
        return void canvas.current?.zoom(0);
      case "zoom":
        return void canvas.current?.zoom(action.by === "in" ? 1.5 : 1 / 1.5);
      case "replay":
        return chooseLens(lens === "replay" ? (selected === null ? "atlas" : "focus") : "replay");
      case "escape":
        return escape();
    }
  };

  // The graph's keys, from the one table in keymap.ts. They count where the reader is on this screen (or
  // on nothing at all), never in a field, under a modal or in the panel beside the map.
  const latest = useRef(act);
  latest.current = act;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as Node | null;
      if (target && target !== document.body && !screen.current?.contains(target)) return;
      if (document.querySelector('[aria-modal="true"], dialog[open]')) return;
      const action = resolveKey(e);
      if (!action) return;
      e.preventDefault();
      latest.current(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const changedAsked = values.changed === "week";
  const agentsAsked = values.agents === "week";
  const facets = useMemo<FilterFacet[]>(() => {
    const per = <T,>(pick: (i: number) => T | T[] | null) => {
      const counts = new Map<T, number>();
      for (let i = 0; i < model.n; i++) {
        if (nodes.folder[i] === 1) continue;
        const v = pick(i);
        for (const x of Array.isArray(v) ? v : v === null ? [] : [v]) counts.set(x, (counts.get(x) ?? 0) + 1);
      }
      return counts;
    };
    const bySpace = per((i) => nodes.space[i]!);
    const byKind = per((i) => nodes.kind[i]!);
    const byAuthor = per((i) => nodes.authors[i]!);
    const byTag = per((i) => nodes.tags[i]!);
    // Branches worth narrowing to: every page holding at least two, named by its place.
    const branches: FilterFacet["options"][number][] = [];
    for (let i = 0; i < model.n; i++) {
      const inside = model.end[i]! - i - 1;
      if (inside < 2) continue;
      const path: string[] = [];
      for (let p = nodes.parent[i]!; p >= 0; p = nodes.parent[p]!) path.unshift(nodes.title[p]!);
      branches.push({ value: String(i), label: [spaces[nodes.space[i]!]!.name, ...path, nodes.title[i]!].join(" / "), hint: inside });
    }
    const out: FilterFacet[] = [
      { name: "space", label: "Space", options: spaces.map((s, k) => ({ value: String(k), label: s.name, hint: bySpace.get(k) ?? 0 })).filter((o) => o.hint > 0) },
      { name: "branch", label: "Branch", options: branches, search: true },
      { name: "kind", label: "Kind", options: [...byKind.keys()].sort().map((k) => ({ value: String(k), label: KIND_NAMES[k]!, hint: byKind.get(k) })) },
      {
        name: "author",
        label: "Author",
        options: [...byAuthor.entries()].sort((a, b) => b[1] - a[1]).map(([a, n]) => ({ value: String(a), label: authors[a]!.name + (authors[a]!.agent ? " (agent)" : ""), hint: n, avatar: true })),
      },
    ];
    // Home's figures open the graph on these two, so each is offered whenever it is asked for, even at none.
    const week = model.payload.at - WEEK;
    const changedThisWeek = per((i) => (nodes.changed[i]! >= week ? 1 : null)).get(1) ?? 0;
    if (changedThisWeek || changedAsked) out.push({ name: "changed", label: "Changed", options: [{ value: "week", label: "In the past week", hint: changedThisWeek }] });
    const byAgents = per((i) => (nodes.aiAt[i]! > 0 ? 1 : null)).get(1) ?? 0;
    const byAgentsThisWeek = per((i) => (nodes.aiAt[i]! >= week ? 1 : null)).get(1) ?? 0;
    if (byAgents || agentsAsked)
      out.push({
        name: "agents",
        label: "Agents",
        options: [
          ...(byAgents ? [{ value: "yes", label: "Written by an agent", hint: byAgents }] : []),
          ...(byAgentsThisWeek || agentsAsked ? [{ value: "week", label: "First written this week", hint: byAgentsThisWeek }] : []),
        ],
      });
    if (tags.length) out.push({ name: "tag", label: "Tag", options: [...byTag.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => ({ value: String(t), label: tags[t]!, hint: n })) });
    // The products whose records pages link to: narrowing to one keeps its records and the pages that link them.
    const suiteModel = model.suite;
    if (suiteModel) {
      const linked = suiteModel.payload.apps.map((_, a) => suiteModel.payload.records.app.filter((x, r) => x === a && suiteModel.degree[r]! > 0).length);
      const options = suiteModel.payload.apps.map((a, k) => ({ value: String(k), label: a.name, hint: linked[k]! })).filter((o) => o.hint > 0);
      if (options.length) out.push({ name: "suite", label: "Suite", options });
    }
    return out;
  }, [model, nodes, spaces, authors, tags, changedAsked, agentsAsked]);

  const hoveredItem = hovered ? itemOf(hovered) : undefined;
  // In 3D a page is read in the side panel, so it gets no card of its own; a record has no page to open, so its card is drawn at its
  // cube. Pointing at another cube lights and names it, as the map does. The map keeps its docked card for both.
  const heldIsRecord = selected !== null && recordOf(model, selected) >= 0;
  const card =
    view === "3d"
      ? heldIsRecord
        ? { node: selected!, pinned: true }
        : null
      : hoveredItem !== undefined
        ? { node: hoveredItem, pinned: false }
        : selected !== null
          ? { node: selected, pinned: true }
          : null;
  const anchored = view === "3d" && card !== null && lens !== "path" && lens !== "tend";
  // The key names each product drawn, and any that did not answer in time.
  // Read before the key's own switches, so a product switched off keeps its row to switch it back on.
  const keyApps = useMemo(() => {
    const linked = visibleRecords(model, shown, filters);
    return (model.suite?.payload.apps ?? []).map((a, k) => ({ ...a, k })).filter(({ k }) => model.suite!.payload.records.app.some((x, r) => x === k && linked[r]));
  }, [model, shown, filters]);
  const silent = (suite?.apps ?? []).filter((a) => !a.answered);
  const setDustChoice = (d: boolean) => {
    setDust(d);
    writeChoice("library:graph-unlinked", d ? "shown" : "tray");
  };
  const unlinkedCount = useMemo(() => {
    let n = 0;
    // Pages, not files: a file is a page's attachment as often as a page of its own, and seldom linked.
    for (let i = 0; i < model.n; i++) if (shown[i] && model.unlinked[i] && nodes.kind[i] !== 1) n++;
    return n;
  }, [model, shown, nodes]);
  const asOf = at === null ? null : new Date(at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

  // How fresh it is: when the server read the graph, or the moment the time control holds.
  const asOfWords = asOf ? <>as it stood on {asOf}</> : <>as of <AsOf at={new Date(model.payload.at * 1000)} /></>;

  const filtered = Object.values(values).some(Boolean);
  // The screen is the instrument, edge to edge: its controls float over the map (or the list) as glass. The query
  // is the one way to narrow, with Filter inside it; the lenses are the top centre, the views the top right.
  const bar = (
    <div className="lib-graph-bar">
      <div className="lib-graph-bar-left">
        <GraphQuery
          model={model}
          shown={shown}
          value={query}
          onChange={setQuery}
          onGo={(i) => select(i, { fly: true })}
          onCommit={() => (goToMatch.current = true)}
          matchCount={litCount}
          total={model.n}
          facets={facets}
          filters={values}
          onFilters={setValues}
        />
        {/* The scope sentence (den canon v9, 4.4): what the counts cover, then the counts of what is in view, and the
            moment when the time control holds one. The agents' count is a filter: pressed, the map shows what agents wrote. */}
        <p className="lib-graph-scope" aria-live="polite" data-graph-reserve>
          <b>{filtered ? "In view" : "Everything you can open"}</b>
          <span className="lib-graph-stats">
            {spreadWords(stats)} · {count(stats.links, "link", "links")}
            {stats.records > 0 && <> · {count(stats.records, "record from another product", "records from other products")}</>}
          </span>
          {stats.agents > 0 && (
            <span>
              <button type="button" className="lib-graph-agents" aria-pressed={values.agents === "yes"} onClick={() => setValues((v) => ({ ...v, agents: v.agents === "yes" ? "" : "yes" }))}>
                {count(stats.agents, "written by an agent", "written by agents")}
              </button>
            </span>
          )}
          <span>{asOfWords}</span>
        </p>
      </div>
      <LensBar lens={lens} onLens={chooseLens} />
      <ViewBar
        view={view}
        has3d={has3d}
        onView={(v) => {
          setView(v);
          writeChoice("library:graph-view", v);
        }}
      />
    </div>
  );

  const inspector = (
    <Inspector
    model={model}
    index={indexOf}
    card={card}
    records={records}
    shown={shown}
    unlinked={lens === "tend" ? 0 : unlinkedCount}
    // The button names the pages not linked yet, so it opens their list (it opened Missing links, a
    // different list, with these pages behind a second button).
    onTend={() => {
      chooseLens("tend");
      setTray(true);
    }}
    onClose={() => select(null, { announce: false })}
    onStep={readPage}
    onOpen={(page) => preview.open(nodes.id[page]!)}
    onConnect={choose}
  >
    {lens === "path" ? (
      <section className="lib-graph-card" aria-label={LENS_NAMES.path} data-slide data-graph-reserve>
                <PanelBar title={LENS_NAMES.path} note="How two pages are linked, step by step" onClose={leaveLens} />
        <PathPanel
          from={pinnedPages[0]}
          to={pinnedPages[1]}
          model={model}
          onFocus={focusPage}
          onClear={() => {
            setPins([]);
            setPathAnswer(null);
          }}
          onAnswer={setPathAnswer}
          empty={
            <div className="lib-graph-choose">
              <ol>
                {[0, 1].map((k) => (
                  <li key={k} data-chosen={pins[k] !== undefined || undefined}>
                    <span>{k === 0 ? "From" : "To"}</span>
                    {pins[k] !== undefined ? <b>{itemTitle(model, pins[k]!)}</b> : <i>not chosen yet</i>}
                  </li>
                ))}
              </ol>
              {selected !== null && !heldIsRecord && !pins.includes(selected) ? (
                <Button size="sm" variant="primary" onClick={choose}>
                  Use “{nodes.title[selected]}”
                </Button>
              ) : (
                <p className="fx-hint">Click a page on the graph, then use it here.</p>
              )}
            </div>
          }
        />
      </section>
    ) : lens === "tend" ? (
      tray ? (
        <Tray
          model={model}
          shown={shown}
          dust={dust}
          onDust={setDustChoice}
          onClose={() => setTray(false)}
        />
      ) : (
        <section className="lib-graph-card" aria-label={LENS_NAMES.tend} data-slide data-graph-reserve>
                  <PanelBar title={LENS_NAMES.tend} note="Pages named in others, not linked yet" onClose={leaveLens} />
          <TendPanel space={filters.space !== undefined ? spaces[filters.space]?.id : undefined} onFocus={focusPage} />
          {unlinkedCount > 0 && (
            <footer>
              <Button size="sm" variant="ghost" onClick={() => setTray(true)}>
                {count(unlinkedCount, "page", "pages")} not linked yet
              </Button>
            </footer>
          )}
        </section>
      )
    ) : undefined}
  </Inspector>
  );

  return (
    <div className="lib-graph-screen" data-view={view} data-lens={lens} ref={screen}>
      <h1 className="fx-sr-only">Graph</h1>
      {view === "list" ? (
        <>
          {bar}
          <GraphList model={model} shown={shown} records={records} />
        </>
      ) : (
        <div
          className="lib-graph-stage"
          tabIndex={0}
          role="group"
          aria-roledescription="graph"
          aria-label={`Graph of ${count(stats.pages, "page", "pages")} and ${count(stats.links, "link", "links")}`}
          aria-describedby="graph-keys"
          data-units={units.length}
          data-links={scene.edges.length}
          data-clustered={units.some((u) => u.kind === "branch" || u.kind === "space") || undefined}
          data-records={drawnRecords.size || undefined}
          data-record-folds={units.filter((u) => u.kind === "app").length || undefined}
        >
          <AsListDoor
            onView={(v) => {
              setView(v);
              writeChoice("library:graph-view", v);
            }}
          />
          {bar}
          <p id="graph-keys" className="fx-sr-only">
            Keys 1 to 5 choose what the graph shows: {LENSES.map((l) => LENS_NAMES[l]).join(", ")}. Arrow keys focus the best connected page, then choose among its neighbours, the records it links to among them; Enter steps to the one chosen, Backspace steps back, Space or O reads the focused page beside the map, Shift and Enter opens it, P pins it, F fits everything, 0 resets the view, T replays the graph growing. Escape takes one layer away: the page being read, then the pins, then the focus, then the query. Plus and minus zoom; in 3D, drag to turn the graph. List shows the same graph as text.
          </p>
          <p className="fx-sr-only" aria-live="polite">{announce}</p>
          <GraphView
            // A new renderer for each drawing: the map and the globes keep no camera in common.
            key={view}
            orbit={view === "3d"}
            className="lib-graph-view"
            scene={scene}
            look={INSTRUMENT_LOOK}
            selected={selected === null ? null : itemKey(model, selected)}
            fly={fly}
            cursor={cursor >= 0 && neighbours[cursor] ? itemKey(model, neighbours[cursor]!.node) : null}
            moment={at ?? Infinity}
            fresh={fresh}
            reserve={reserve}
            onHover={setHovered}
            onClick={onClick}
            onStageClick={() => select(null, { announce: false })}
            onReady={(c) => {
              canvas.current = c;
              setRenderer(c);
            }}
          />
          <div className="lib-graph-zoom" role="group" aria-label="Zoom" data-graph-reserve>
            <button type="button" className="lib-graph-tool" aria-label="Show everything" onClick={() => void canvas.current?.zoom(0)}>
              <FitIcon />
            </button>
            <button type="button" className="lib-graph-tool" aria-label="Zoom in" onClick={() => void canvas.current?.zoom(1.5)}>
              <ZoomInIcon />
            </button>
            <button type="button" className="lib-graph-tool" aria-label="Zoom out" onClick={() => void canvas.current?.zoom(1 / 1.5)}>
              <ZoomOutIcon />
            </button>
          </div>
          {(trail.length > 0 || pins.length > 0) && selected !== null && (
            <nav aria-label="Pages walked" className="lib-graph-trail" data-graph-reserve style={{ position: "absolute", zIndex: 3, left: 12, top: "calc(var(--lib-graph-top, 56px) + 4px)", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4, maxWidth: "55%" }}>
              {[...trail, selected].map((item, k, all) => (
                <span key={`${k}:${item}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  {k < all.length - 1 ? (
                    <button
                      type="button"
                      className="fx-btn fx-btn-ghost fx-btn-xs"
                      onClick={() => {
                        setTrail(trail.slice(0, k));
                        select(item, { fly: true });
                      }}
                    >
                      {itemTitle(model, item)}
                    </button>
                  ) : (
                    <span aria-current="location">{itemTitle(model, item)}</span>
                  )}
                  {k < all.length - 1 && <span aria-hidden="true">›</span>}
                </span>
              ))}
              {pins.length > 0 && <span style={{ marginLeft: 8 }}>{pins.length === 1 ? "1 pinned" : "2 pinned"}</span>}
            </nav>
          )}
          <div className="lib-graph-key" data-open={keyOpen || undefined} data-graph-reserve>
            {keyOpen && (
              <ul id="graph-key-list" aria-label="Key">
                {colours.legend.map((l) => (
                  <KeyRow key={`${l.slot}:${l.label}`} on={!keyOff.has(`slot:${colourBy}:${l.slot}`)} onToggle={() => toggleKey(`slot:${colourBy}:${l.slot}`)}>
                    <LegendSwatch slot={l.slot} />
                    {l.label}
                  </KeyRow>
                ))}
                {view === "3d" && (
                  <>
                    <KeyRow on={!keyOff.has("kind:0")} onToggle={() => toggleKey("kind:0")}><FormSwatch form="cube" />Doc</KeyRow>
                    <KeyRow on={!keyOff.has("kind:1")} onToggle={() => toggleKey("kind:1")}><FormSwatch form="pyramid" />File</KeyRow>
                    <KeyRow on={!keyOff.has("kind:2")} onToggle={() => toggleKey("kind:2")}><FormSwatch form="coin" />Interactive page</KeyRow>
                    {keyApps.length > 0 && <KeyRow on={!keyOff.has("records")} onToggle={() => toggleKey("records")}><FormSwatch form="gem" />Record in another product</KeyRow>}
                    {units.some((u) => u.kind === "branch" || u.kind === "space") && <li><FormSwatch form="orb" />Folded place</li>}
                  </>
                )}
                <KeyRow on={!keyOff.has("agents")} onToggle={() => toggleKey("agents")}>
                  <LegendSwatch ring />
                  Written by an agent
                </KeyRow>
                <KeyRow on={typedOn} onToggle={() => toggleKey("typed")}>
                  <LegendSwatch typed />
                  Typed link
                </KeyRow>
                {(dust || unlinkedCount > 0) && (
                  <KeyRow on={dust} onToggle={() => setDustChoice(!dust)}>
                    <LegendSwatch dust />
                    Not linked yet
                  </KeyRow>
                )}
                {keyApps.map((a) => (
                  <KeyRow key={a.app} on={!keyOff.has(`app:${a.k}`)} onToggle={() => toggleKey(`app:${a.k}`)}>
                    <LegendSwatch mark={a.mark} />A record in {a.name}
                  </KeyRow>
                ))}
                {silent.map((a) => (
                  <li key={`silent:${a.app}`} className="lib-graph-key-note">
                    {a.name} did not answer: its records are left out
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="lib-graph-key-toggle" aria-expanded={keyOpen} aria-controls={keyOpen ? "graph-key-list" : undefined} onClick={() => setKeyOpen((o) => !o)}>
              Key
            </button>
          </div>
          {anchored ? (
            <div className="lib-graph-anchor" key={itemKey(model, card!.node)} ref={setAnchorEl}>
              {inspector}
            </div>
          ) : (
            inspector
          )}
          {lens === "replay" ? (
            <TimeControl model={model} at={at} onAt={setAt} playing={playing} onPlaying={setPlaying} onClose={leaveLens} pages={stats.pages} links={stats.links} />
          ) : (
            // The way back to it: the time control is a lens, and this is its door, at the foot of the map.
            <button type="button" className="lib-graph-timeline-open" data-graph-reserve onClick={() => chooseLens("replay")}>
              <ClockIcon size={15} />
              Timeline
              <kbd className="fx-kbd">T</kbd>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A row of the key that is also its switch: pressed while what it names is drawn, so a click hides it and another brings it back. */
function KeyRow({ on, onToggle, children }: { on: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <li>
      <button type="button" className="lib-graph-key-row" aria-pressed={on} data-off={on ? undefined : ""} onClick={onToggle}>
        {children}
      </button>
    </li>
  );
}
