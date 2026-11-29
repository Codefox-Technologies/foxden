/**
 * The graph's drawing (design §7.4): sigma.js on WebGL, over graphology, framework-free so the full
 * screen, a page's local graph and home's constellation share one renderer. It draws what it is given
 * (a `Scene`) and reports what the reader points at; it decides nothing about what to show.
 *
 * Its own vocabulary, said once (the look is palette.ts's: three hues on a dark stage):
 * - a linked page is a disc sized by its connections, in its space's colour, lit from the top (shapes.ts) with a
 *   1px rim a step darker; one an agent wrote or changed wears a ring in a pale grey instead; a page with no link
 *   either way is dust: small, pale, a quiet field that never competes with what is linked;
 * - a space's territory is its colour at 10% fading to nothing at its rim, outlined by its kind (team solid, client
 *   matter dashed, from git dotted), a big branch's an outline inside it;
 * - a halo (1.8 times the radius, the hue at 22%) is drawn only round what is lit or pointed at;
 * - a cluster is a larger disc, named by its place;
 * - a record in Fennec, Arctic or Corsac is a pale grey tile in the neutral's rim carrying its product's two-letter
 *   mark, once it is drawn big enough to hold it; its product is a tile at the map's edge, named like a space;
 * - a link is a thread in its page's colour with a soft shading round it, deeper and arrowed when typed, and a
 *   slow light travels along it from the page that wrote it (not under reduced motion);
 * - pointing at a page draws it in the selection's look (a 2px pale claret ring and a bloom of claret), lights its neighbours
 *   and the threads between them in their colours, and lets the rest fall back.
 *
 * What each mark and thread is drawn in is `INKS`, which the 3D view (orbit.ts) draws with too.
 *
 * Every name is placed by one pass after every frame, the most important first, and never on top of
 * another: the page pointed at or focused, then places (spaces and branches, HTML over the canvas),
 * then pages by priority (`labels.ts`: degree x nearness to the focus x query match, 40 names in the view
 * at most), then typed links' names.
 *
 * Focus and context (`gradient.ts`): what is focused (hovered, else chosen) is drawn at full strength, one
 * link away at 85%, two at 45%, a query match at 70%, the rest at 12% and grey; pins stay full. On the full
 * screen the threads stay hidden until a page is focused or hovered (a small view draws them all). A name that would collide, or run off the view,
 * is left out (or drawn on the page's other side), so no two names ever overprint.
 */
import type Sigma from "sigma";
import type Graph from "graphology";
import type { NodeDisplayData, PartialButFor } from "sigma/types";
import { nodeStrength, strengthColour } from "./gradient";
import { HUB_DEGREE, LABEL_BUDGET, labelPriority, placeGreedy, type LabelBox } from "./labels";
import { HALO, lighten, mix, premultiply, RIM, SELECTION, fromOklch, oklch, withAlpha } from "./palette";
import { firstClear, isClear, MarkGrid, type Box } from "./placement";
import { shapedProgram } from "./shapes";

export interface Look {
  canvas: string;
  /** A space's territory under its pages: shares of its colour over the canvas (palette.ts `TERRITORY`). */
  territory: { middle: number; edge: number; line: number; branch: number };
  ink: string;
  muted: string;
  /** A typed link's faint trace while another page is lit. */
  edge: string;
  /** How much of its colour a page with no link keeps, over the canvas: a tint, so a space's unlinked pages still show its shape. */
  dust: number;
  ai: string;
  /** A page changed lately: how much OKLCH lightness its own colour is deepened by. */
  lately: number;
  /** A record's tile, under its product's mark, and its rim. */
  record: string;
  recordRim: string;
  /** Fallen back while another page is lit: the colour nodes and threads recede toward. */
  dimmed: string;
  /** The selection's ring, the rail's pale claret. */
  select: string;
  /** The selection's bloom: claret, never a mark. */
  accent: string;
  accentSoft: string;
  accentSoft2: string;
  accentLine: string;
  /** The halo behind a label, so it reads over threads. */
  halo: string;
}

export interface SceneNode {
  key: string;
  x: number;
  y: number;
  size: number;
  color: string;
  /** Always a disc in 2D (palette.ts `SHAPES`); a space's kind is its territory's outline. */
  shape?: number;
  label: string;
  /** The title as written, before the map cleaned or qualified it (the hover card and the list say this one). */
  fullTitle?: string;
  /** A page's kind (`KIND_CODES`): the 3D view draws a doc as a cube, a file as a slab, an interactive page as a tablet. */
  pageKind?: string;
  /** Distinct pages linked to or from: a label's weight and its priority. */
  degree?: number;
  /** Written or changed by an agent. */
  ai?: boolean;
  dust?: boolean;
  cluster?: { members: number };
  /** Always labelled (the focused page, a hub in a small view). */
  forceLabel?: boolean;
  /** Changed lately: a deeper cut of its colour, a size up, and named, so a glance shows where work is happening. */
  glow?: boolean;
  /** The page a local graph is about: drawn larger, in its colour, ringed in claret's edge. */
  root?: boolean;
  /** When it first appeared and when an agent first wrote it (seconds), for the time control; 0 for never. */
  born?: number;
  aiAt?: number;
  /** A record's product, as its two-letter mark (`Fe`), drawn inside the disc in the ink. */
  mark?: string;
}

export interface SceneEdge {
  key: string;
  source: string;
  target: string;
  size: number;
  /** The colour of the page the link is written in: what its thread and glow are drawn in. */
  color?: string;
  /** A typed link's names. */
  label?: string;
  typed?: boolean;
  /** How far the thread bows, as a share of its length; 0.18 when unset. */
  curvature?: number;
  /** When the link was first written (seconds). */
  since?: number;
}

export interface SceneLabel {
  key: string;
  x: number;
  y: number;
  text: string;
  /** The name as written, before it was cleaned for the map. */
  full?: string;
  /** 0 a space, 1 a branch, 2 a small branch: lower tiers win a collision and show further out. */
  tier: 0 | 1 | 2;
  count?: number;
  /** Sits above its point (a space's name on its disc's rim) rather than centred on it. */
  rim?: boolean;
  /** The branch's disc in graph units: named only once it is drawn big enough to need a name. */
  radius?: number;
  /** A space's kind, drawn as a glyph before its name (graph-labels.css). */
  kind?: SpaceKind;
  /** A space's name: drawn whenever its circle is, however small or crowded (`circle` is that circle, in graph units). */
  circle?: number;
}

/** A space's kind as the model names it: `team`, `client` (a matter) or `mirrored` (from git). */
export type SpaceKind = "team" | "client" | "mirrored";
/** A territory's outline by kind: dash and gap in px, empty for solid. */
export const OUTLINE: Record<SpaceKind, number[]> = { team: [], client: [6, 4], mirrored: [1, 3] };
/** A payload space's kind word (free text: personal, a custom type's key...) as an outline: client and mirrored have theirs, all else is solid. */
/**
 * A space's outline from its slot (model.ts spaceSlot: its manager's choice, else a mirror's, else its type's),
 * never from a fixed kind name (0043, no-fixed-kinds.test.ts): the first slot solid, the second dashed, the third
 * (a mirror's own) dotted, the neutral solid.
 */
export const spaceKindOf = (slot: number): SpaceKind => (slot === 2 ? "client" : slot === 3 ? "mirrored" : "team");

/** A region of the map drawn under everything: a space's territory, or a big branch's outline. */
export interface SceneRegion {
  x: number;
  y: number;
  /** In graph units, like the positions. */
  r: number;
  color: string;
  /** A space is a territory with an edge; a branch an edge alone. */
  filled: boolean;
  /** A space's kind, told by its outline: team solid, client matter dashed, from git dotted. */
  kind?: SpaceKind;
}

export interface Scene {
  nodes: SceneNode[];
  edges: SceneEdge[];
  labels: SceneLabel[];
  regions?: SceneRegion[];
}

export interface CanvasOptions {
  container: HTMLElement;
  look: Look;
  /** A small view (a page's panel, home's band): fewer labels, no zoom on the wheel until it is clicked. */
  compact?: boolean;
  /**
   * When threads are drawn: "focus" hides them until a page is focused or hovered (its own, and a chosen page's),
   * "always" draws them all. Unset: "focus" on the full screen, "always" in a small view.
   */
  threads?: "focus" | "always";
  onClick?: (key: string) => void;
  onHover?: (key: string | null) => void;
  onStageClick?: () => void;
}

const FONT = "var(--brand-font-body), 'Source Sans 3', system-ui, sans-serif";
/** Past this many threads, the camera moves without them and they draw without a glow. */
const BUSY_EDGES = 3_000;
/** The most threads a light travels along at once. */
const FLOWING = 220;
/** The longest name drawn whole; past it, cut with an ellipsis. */
export const LONGEST = 30;
/** Scene labels arrive cleaned (`labels.ts`); this only guards a name that did not. */
const LABEL_MAX = 64;

/** A light's gradient, from its middle out (`fade` 0 to 1 along its run): a pale core, a bead of its colour, a soft glow. */
export function lightStops(glow: CanvasGradient, look: Look, colour: string, fade: number): void {
  glow.addColorStop(0, withAlpha(look.ink, 0.95 * fade));
  glow.addColorStop(0.22, withAlpha(colour, 0.95 * fade));
  glow.addColorStop(0.5, withAlpha(colour, 0.3 * fade));
  glow.addColorStop(1, withAlpha(colour, 0));
}

/**
 * What each mark and thread is drawn in, said once for the map and the globes (orbit.ts): three hues on a dark stage.
 * A thread is its page's colour; typed, a paler cut, arrowed; lit (its page pointed at or held), its page's colour at
 * full strength, which holds 3:1 on the stage. Colours here are straight; each renderer premultiplies for its blend.
 */
export const INKS = {
  /** A linked page's rim: a 1px edge a long step darker than its colour, at 60% of its chroma. */
  rim: (_look: Look, colour: string) => {
    const { l, c, h } = oklch(colour);
    return fromOklch(Math.max(0, l - RIM.drop), c * RIM.chroma, h);
  },
  /** A halo: the hue at 22% over the stage (opaque, for sigma), only on what is lit or pointed at. */
  halo: (look: Look, colour: string) => mix(colour, look.canvas, HALO.alpha),
  thread: (look: Look, tint: string, typed?: boolean) => (typed ? withAlpha(mix(tint, look.ink, 0.75), 0.85) : withAlpha(tint, 0.5)),
  shading: (_look: Look, tint: string, typed?: boolean) => withAlpha(tint, typed ? 0.14 : 0.08),
  lit: (_look: Look, tint: string) => withAlpha(tint, 1),
  litShading: (_look: Look, tint: string, typed?: boolean) => withAlpha(tint, typed ? 0.26 : 0.2),
  /** The light travelling along a thread: a bead of its page's colour round a pale core. */
  light: (_look: Look, tint: string) => tint,
  /** Changed lately: its own colour, lightened. */
  lately: (look: Look, colour: string) => lighten(colour, look.lately),
  /** Just arrived in a replay: lighter still, for a moment. */
  fresh: (look: Look, colour: string) => lighten(colour, look.lately * 2),
  /** Fallen back while another page is lit: toward the dimmed grey (gradient.ts `strengthColour`). */
  dimmed: (look: Look, colour: string, dust?: boolean) => mix(colour, look.dimmed, dust ? look.dust * 0.35 : 0.2),
};

/** A lit thread's width in px. */
export const LIT_THREAD = 1.25;

/** A name as drawn: whole, or cut with an ellipsis past the longest. */
const shortName = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST - 1).trimEnd()}…` : text);

/** A point on the quadratic curve sigma's curved edges draw (@sigma/edge-curve), in the view's pixels. */
export function curvePoint(a: { x: number; y: number }, b: { x: number; y: number }, curvature: number, t: number) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const cx = (a.x + b.x) / 2 + dy * curvature;
  const cy = (a.y + b.y) / 2 - dx * curvature;
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * cx + t * t * b.x, y: u * u * a.y + 2 * u * t * cy + t * t * b.y };
}

/** The family a canvas label draws in: the page's own body face, read once it is loaded. */
export function bodyFamily(el: HTMLElement): string {
  const family = getComputedStyle(el).getPropertyValue("--brand-font-body").trim();
  return family ? `${family}, "Source Sans 3", system-ui, sans-serif` : '"Source Sans 3", system-ui, sans-serif';
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The boxes, in the view's pixels, of what the screen lays over it (`data-graph-reserve` in the view's stage). */
export function reservedBoxes(container: HTMLElement): Box[] {
  const stage = container.closest(".lib-graph-stage, .lib-graph-mini-stage") ?? container.parentElement;
  if (!stage) return [];
  const origin = container.getBoundingClientRect();
  return [...stage.querySelectorAll<HTMLElement>("[data-graph-reserve]")].flatMap((el) => {
    const r = el.getBoundingClientRect();
    return r.width && r.height ? [[r.left - origin.left - 4, r.top - origin.top - 4, r.right - origin.left + 4, r.bottom - origin.top + 4] as Box] : [];
  });
}

export class GraphCanvas {
  private sigma: Sigma | null = null;
  private graph: Graph | null = null;
  private labelLayer: HTMLDivElement;
  private regionLayer: HTMLCanvasElement;
  /** Pages' and typed links' names, drawn by the one placement pass. */
  private inkLayer: HTMLCanvasElement;
  /** The light travelling along links. */
  private flowLayer: HTMLCanvasElement;
  private regions: SceneRegion[] = [];
  private labelEls = new Map<string, HTMLDivElement>();
  private labelSizes = new Map<string, [number, number]>();
  private sceneLabels: SceneLabel[] = [];
  /** Pages in the order their names are tried: forced first, then the heaviest. */
  private nameOrder: string[] = [];
  /** Records and products' folded records, by key, with the mark each carries. */
  private marks = new Map<string, string>();
  private flowEdges: Array<{ key: string; source: string; target: string; curvature: number; color: string; phase: number; speed: number }> = [];
  private flowFrame = 0;
  private family = '"Source Sans 3", system-ui, sans-serif';
  private hovered: string | null = null;
  private selected: string | null = null;
  private neighbours = new Set<string>();
  private dim = false;
  /** The focus gradient (`gradient.ts`), over the scene's nodes in order. */
  private keys: string[] = [];
  private index = new Map<string, number>();
  private adjacency: number[][] = [];
  private degrees: number[] = [];
  private strength: Float32Array = new Float32Array(0);
  private hops: Int8Array = new Int8Array(0);
  /** Something recedes: a focus or a query is in play. */
  private fading = false;
  /** A page is in focus (hovered or chosen): link distances mean something. */
  private focused = false;
  /** The pages that may carry a name: not dust, not a cluster. */
  private nameable = new Set<string>();
  private queryKeys: Set<string> | null = null;
  private pinKeys = new Set<string>();
  /** The keyboard's chosen neighbour of the selected page: ringed, the next step if taken. */
  private cursor: string | null = null;
  /** How much smaller than designed the discs draw, on a narrow view. */
  private sizeScale = 1;
  /** The time control's moment (seconds): later pages and links are not drawn yet. */
  private moment = Infinity;
  /** How long a page or link counts as just arrived during a replay, in seconds of the replayed span. */
  private fresh = 0;
  private ready: Promise<void>;
  private killed = false;
  /** Whether a scene has been drawn: a ratio frames the first only. */
  private framed = false;
  private still = false;

  constructor(private opts: CanvasOptions) {
    const layer = (tag: "canvas" | "div", className: string) => {
      const el = document.createElement(tag);
      el.className = className;
      el.setAttribute("aria-hidden", "true");
      return el;
    };
    this.regionLayer = layer("canvas", "lib-graph-regions") as HTMLCanvasElement;
    this.flowLayer = layer("canvas", "lib-graph-flow") as HTMLCanvasElement;
    this.inkLayer = layer("canvas", "lib-graph-ink") as HTMLCanvasElement;
    this.labelLayer = layer("div", "lib-graph-labels") as HTMLDivElement;
    this.ready = this.mount();
  }

  private async mount(): Promise<void> {
    const [{ default: SigmaClass }, { default: GraphClass }, curve, border] = await Promise.all([
      import("sigma"),
      import("graphology"),
      import("@sigma/edge-curve"),
      import("@sigma/node-border"),
    ]);
    // Killed while its modules loaded (React mounts, unmounts and mounts again in development): make nothing,
    // or a second renderer would draw a stale scene under the live one and take its pointer.
    if (this.killed) return;
    const { look, container, compact } = this.opts;
    this.family = bodyFamily(container);
    this.still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Multi, so a thread's glow can be a second, wider edge under it.
    this.graph = new GraphClass({ type: "directed", multi: true, allowSelfLoops: false });
    // Sigma draws no names (the placement pass does); pointing at a mark, or holding it, lights it: a halo of its hue
    // (1.8 times its radius, 22%), and, for the page in hand, a 2px pale claret ring in a soft bloom of claret.
    const drawHover = (ctx: CanvasRenderingContext2D, data: PartialButFor<NodeDisplayData, "x" | "y" | "size" | "label" | "color">) => {
      const held = (data as { held?: boolean }).held;
      ctx.beginPath();
      ctx.arc(data.x, data.y, data.size * HALO.reach, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(data.color, HALO.alpha);
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      ctx.arc(data.x, data.y, data.size + 1, 0, Math.PI * 2);
      if (held) {
        ctx.shadowColor = withAlpha(look.accent, SELECTION.bloom);
        ctx.shadowBlur = SELECTION.blur;
      }
      ctx.lineWidth = held ? SELECTION.ring : 1;
      ctx.strokeStyle = held ? look.select : withAlpha(look.ink, 0.6);
      ctx.stroke();
      ctx.restore();
    };
    const none = () => {};
    const create = border.createNodeBorderProgram;
    // A linked page: a 1px rim a step darker, round a fill lit from the top.
    const NodeRing = shapedProgram(
      create,
      {
        borders: [
          { size: { value: 1, mode: "pixels" }, color: { attribute: "ringColor" } },
          { size: { fill: true }, color: { attribute: "color" } },
        ],
        drawLabel: none,
        drawHover,
      },
      true,
    );
    // A page an agent wrote or changed: a ring in a pale grey, cut from the fill by a sliver of the stage.
    const Agent = shapedProgram(create, {
      borders: [
        { size: { value: 0.26 }, color: { attribute: "ringColor" } },
        { size: { value: 0.1 }, color: { value: look.canvas } },
        { size: { fill: true }, color: { attribute: "color" } },
      ],
      drawLabel: none,
      drawHover,
    });
    // A cluster: a larger disc, as a page is drawn; its halo comes only when it is lit.
    const Cluster = shapedProgram(
      create,
      {
        borders: [
          { size: { value: 1, mode: "pixels" }, color: { attribute: "ringColor" } },
          { size: { fill: true }, color: { attribute: "color" } },
        ],
        drawLabel: none,
        drawHover,
      },
      true,
    );
    // A record, a product's folded records: a hairline in the quiet grey round the grey tile.
    const Tile = shapedProgram(create, {
      borders: [
        { size: { value: 1.5, mode: "pixels" }, color: { attribute: "color" } },
        { size: { fill: true }, color: { attribute: "fillColor" } },
      ],
      drawLabel: none,
      drawHover,
    });
    // Dust: a fill alone.
    const Dot = shapedProgram(create, { borders: [{ size: { fill: true }, color: { attribute: "color" } }], drawLabel: none, drawHover });
    this.sigma = new SigmaClass(this.graph, container, {
      allowInvalidContainer: true,
      renderLabels: false,
      renderEdgeLabels: false,
      enableEdgeEvents: false,
      defaultNodeType: "dot",
      defaultEdgeType: "plain",
      nodeProgramClasses: { ring: NodeRing, agent: Agent, cluster: Cluster, tile: Tile, dot: Dot },
      edgeProgramClasses: { plain: curve.default, typed: curve.EdgeCurvedArrowProgram },
      labelFont: FONT,
      defaultDrawNodeLabel: none,
      defaultDrawNodeHover: drawHover,
      zIndex: true,
      // A small view sits in a page that scrolls: the wheel scrolls the page, and the view pans by drag.
      enableCameraZooming: !compact,
      minCameraRatio: 0.03,
      maxCameraRatio: 3,
      stagePadding: compact ? 22 : 40,
      nodeReducer: (key, data) => this.reduceNode(key, data as SceneNode & Record<string, unknown>),
      edgeReducer: (key, data) => this.reduceEdge(key, data as SceneEdge & Record<string, unknown>),
    });
    // Under sigma's canvases, the territories; over them, the light on the threads, then every name.
    container.insertBefore(this.regionLayer, container.firstChild);
    container.appendChild(this.flowLayer);
    container.appendChild(this.inkLayer);
    container.appendChild(this.labelLayer);
    this.sigma.on("enterNode", ({ node }) => {
      this.hovered = node;
      this.light();
      this.opts.onHover?.(node);
    });
    this.sigma.on("leaveNode", () => {
      this.hovered = null;
      this.light();
      this.opts.onHover?.(null);
    });
    this.sigma.on("clickNode", ({ node }) => this.opts.onClick?.(node));
    this.sigma.on("clickStage", () => this.opts.onStageClick?.());
    this.sigma.on("afterRender", () => {
      this.drawRegions();
      this.placeNames();
    });
    // Discs are sized in pixels: on a narrow view they shrink a little, so a phone shows a map, not blots.
    const fit = () => {
      const width = this.sigma?.getDimensions().width ?? 1200;
      // A small view is small on purpose: its discs keep their size.
      this.sizeScale = this.opts.compact ? 1 : Math.min(1, Math.max(0.55, Math.sqrt(width / 1100)));
    };
    fit();
    this.sigma.on("resize", fit);
    // A place's name is measured once; measured before its face had loaded it is too narrow, and would let two names
    // touch. Measured again once the faces are in.
    void document.fonts?.ready.then(() => {
      if (this.killed) return;
      this.labelSizes.clear();
      this.sigma?.refresh({ skipIndexation: true });
    });
    if (!this.still) this.flowFrame = requestAnimationFrame((t) => this.flow(t));
  }

  /** Waits for the renderer's modules; every method below waits for it too. */
  whenReady(): Promise<void> {
    return this.ready;
  }

  async setScene(scene: Scene, opts: { fit?: boolean; ratio?: number; fitAll?: boolean } = {}): Promise<void> {
    await this.ready;
    if (!this.sigma) return;
    const graph = this.graph!;
    const { look } = this.opts;
    graph.clear();
    for (const n of scene.nodes) {
      const linked = !n.cluster && !n.dust;
      // A record (and a product's folded records) is a tile: the canon's grey tag ground in its grey rim, its mark upon it.
      const tile = !!n.mark;
      graph.addNode(n.key, {
        ...n,
        shape: n.shape ?? 0,
        color: tile ? look.recordRim : n.color,
        type: tile ? "tile" : n.cluster ? "cluster" : n.ai ? "agent" : linked || n.root ? "ring" : "dot",
        // A linked page's rim is a darker cut of its own colour; an agent's is a pale grey ring; a local graph's page, the selection's ring colour.
        ringColor: n.ai ? look.ai : n.root ? look.select : INKS.rim(look, n.color),
        haloColor: INKS.halo(look, n.color),
        fillColor: look.record,
        zIndex: n.cluster ? 1 : n.dust ? 0 : 2,
      });
    }
    const busy = scene.edges.length > BUSY_EDGES;
    const seen = new Set<string>();
    for (const e of scene.edges) {
      const pair = `${e.source}>${e.target}`;
      if (!graph.hasNode(e.source) || !graph.hasNode(e.target) || seen.has(pair)) continue;
      seen.add(pair);
      // A thread in its page's colour with its shading under it (INKS).
      const tint = e.color ?? look.edge;
      graph.addEdgeWithKey(e.key, e.source, e.target, {
        ...e,
        role: "core",
        type: e.typed ? "typed" : "plain",
        color: premultiply(INKS.thread(look, tint, e.typed)),
        curvature: e.curvature ?? 0.18,
        zIndex: e.typed ? 3 : 2,
      });
      // The shading: a wide, faint thread of the same colour under the core, deepening where links bundle.
      if (!busy)
        graph.addEdgeWithKey(`${e.key}:glow`, e.source, e.target, {
          role: "glow",
          size: e.size * (e.typed ? 5 : 4),
          since: e.since,
          typed: e.typed,
          type: "plain",
          color: premultiply(INKS.shading(look, tint, e.typed)),
          curvature: e.curvature ?? 0.18,
          zIndex: 0,
        });
    }
    this.keys = scene.nodes.map((n) => n.key);
    this.index = new Map(this.keys.map((k, i) => [k, i]));
    this.degrees = scene.nodes.map((n) => n.degree ?? 0);
    const around: Array<Set<number>> = this.keys.map(() => new Set());
    for (const e of scene.edges) {
      const a = this.index.get(e.source);
      const b = this.index.get(e.target);
      if (a === undefined || b === undefined || a === b) continue;
      around[a]!.add(b);
      around[b]!.add(a);
    }
    this.adjacency = around.map((set) => [...set]);
    this.sceneLabels = scene.labels;
    this.regions = scene.regions ?? [];
    const keep = new Set(scene.labels.map((l) => l.key));
    for (const [key, el] of this.labelEls) {
      if (!keep.has(key)) {
        el.remove();
        this.labelEls.delete(key);
        this.labelSizes.delete(key);
      }
    }
    this.marks = new Map(scene.nodes.flatMap((n) => (n.mark ? [[n.key, n.mark] as const] : [])));
    // Names are tried forced first, then by weight: the bigger a page's disc, the sooner its name.
    this.nameOrder = scene.nodes
      .filter((n) => !n.dust && !n.cluster)
      .sort((a, b) => Number(!!b.forceLabel) - Number(!!a.forceLabel) || Number(!!b.glow) - Number(!!a.glow) || b.size - a.size)
      .map((n) => n.key);
    this.nameable = new Set(this.nameOrder);
    // A busy scene drops its threads while the camera moves, and draws them again when it stops.
    this.sigma.setSetting("hideEdgesOnMove", busy);
    this.light();
    const first = !this.framed;
    if (opts.fit || (opts.ratio !== undefined && first)) this.setCamera({ x: 0.5, y: 0.5, ratio: opts.ratio ?? 1 });
    this.framed = true;
    this.sigma.refresh();
    if (first && opts.fitAll) this.fitAll();
  }

  /** A small view's camera ignores a ratio while it may not zoom on the wheel: lift that while framing. */
  private setCamera(state: { x: number; y: number; ratio: number }): void {
    const camera = this.sigma!.getCamera();
    const zooming = camera.enabledZooming;
    camera.enabledZooming = true;
    camera.setState({ ...state, angle: 0 });
    camera.enabledZooming = zooming;
  }

  /**
   * Fits everything the scene draws, its territories included, inside the view with `pad` pixels to spare on every
   * side: a small view (home's, a space's) shows its whole map, never a part of it cut at an edge.
   */
  fitAll(pad = 14): void {
    const sigma = this.sigma;
    if (!sigma) return;
    const xs: number[] = [];
    const ys: number[] = [];
    const framed = (x: number, y: number) => {
      const f = sigma.viewportToFramedGraph(sigma.graphToViewport({ x, y }));
      xs.push(f.x);
      ys.push(f.y);
    };
    for (const r of this.regions) {
      framed(r.x - r.r, r.y - r.r);
      framed(r.x + r.r, r.y + r.r);
    }
    this.graph?.forEachNode((key) => {
      const d = sigma.getNodeDisplayData(key);
      if (d && !d.hidden) {
        xs.push(d.x);
        ys.push(d.y);
      }
    });
    if (!xs.length) return;
    const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    const camera = sigma.getCamera();
    const { width, height } = sigma.getDimensions();
    const a = sigma.viewportToFramedGraph({ x: 0, y: 0 });
    const b = sigma.viewportToFramedGraph({ x: width, y: height });
    // What the view spans in framed units at a ratio of 1, less the padding.
    const spanX = (Math.abs(b.x - a.x) / camera.ratio) * Math.max(0.1, (width - pad * 2) / width);
    const spanY = (Math.abs(b.y - a.y) / camera.ratio) * Math.max(0.1, (height - pad * 2) / height);
    const ratio = Math.min(3, Math.max(0.12, (box.x1 - box.x0) / spanX, (box.y1 - box.y0) / spanY));
    this.setCamera({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2, ratio });
    sigma.refresh({ skipIndexation: true });
  }

  /** The page or cluster held lit (a search result, the keyboard's focus); null lets it go. */
  async select(key: string | null, opts: { fly?: boolean; ratio?: number; shiftX?: number; shiftY?: number } = {}): Promise<void> {
    await this.ready;
    if (!this.sigma) return;
    this.selected = key && this.graph!.hasNode(key) ? key : null;
    this.light();
    if (this.selected && opts.fly) {
      const display = this.sigma.getNodeDisplayData(this.selected);
      if (display) {
        const sigma = this.sigma;
        const camera = sigma.getCamera();
        const ratio = opts.ratio ?? Math.min(camera.ratio, 0.35);
        // Land the page clear of a card over the view: the shift in pixels, as graph units at the new zoom.
        const { width, height } = sigma.getDimensions();
        const a = sigma.viewportToFramedGraph({ x: width / 2, y: height / 2 });
        const b = sigma.viewportToFramedGraph({ x: width / 2 + (opts.shiftX ?? 0), y: height / 2 + (opts.shiftY ?? 0) });
        const target = { x: display.x + (b.x - a.x) * (ratio / camera.ratio), y: display.y + (b.y - a.y) * (ratio / camera.ratio), ratio };
        if (this.still) camera.setState(target);
        else await camera.animate(target, { duration: 600, easing: "cubicInOut" });
      }
    }
  }

  /** The keyboard's chosen neighbour, ringed; null for none. */
  async setCursor(key: string | null): Promise<void> {
    await this.ready;
    if (!this.sigma) return;
    this.cursor = key;
    this.sigma.refresh({ skipIndexation: true });
  }

  /** Draw the graph as it was at `at` (seconds); Infinity is now. `fresh` marks what arrived in that last window. */
  async setMoment(at: number, fresh = 0): Promise<void> {
    await this.ready;
    if (!this.sigma) return;
    this.moment = at;
    this.fresh = fresh;
    // Not skipping indexation: what is hidden is decided there, so a light refresh would draw every page.
    this.sigma.refresh();
    this.chooseFlow();
  }

  async zoom(by: number): Promise<void> {
    await this.ready;
    if (!this.sigma) return;
    const camera = this.sigma.getCamera();
    if (by > 0) await camera.animatedZoom({ duration: this.still ? 0 : 250, factor: by });
    else await camera.animatedReset({ duration: this.still ? 0 : 250 });
  }

  private focus(): string | null {
    return this.hovered ?? this.selected;
  }

  private light(): void {
    const focus = this.focus();
    this.neighbours = new Set();
    if (focus && this.graph?.hasNode(focus)) {
      this.graph.forEachNeighbor(focus, (n) => this.neighbours.add(n));
      this.neighbours.add(focus);
    }
    this.dim = !!focus;
    this.grade(focus);
    this.labelLayer.dataset.dim = this.dim ? "true" : "false";
    this.chooseFlow();
    this.sigma?.refresh({ skipIndexation: true });
  }

  /** The gradient for this focus: strengths and link distances over the scene's nodes. */
  private grade(focus: string | null): void {
    const count = this.keys.length;
    const at = focus === null ? undefined : this.index.get(focus);
    const f = at === undefined ? null : at;
    const match = this.queryKeys ? Uint8Array.from(this.keys, (k) => (this.queryKeys!.has(k) ? 1 : 0)) : null;
    const pins = [...this.pinKeys].flatMap((k) => (this.index.has(k) ? [this.index.get(k)!] : []));
    this.fading = f !== null || !!match;
    this.focused = f !== null;
    this.strength = nodeStrength({ count, adjacency: this.adjacency, focus: f, match, pins });
    this.hops = new Int8Array(count).fill(-1);
    if (f !== null) {
      this.hops[f] = 0;
      for (const n of this.adjacency[f]!) this.hops[n] = 1;
      for (const n of this.adjacency[f]!) for (const m of this.adjacency[n]!) if (this.hops[m] === -1) this.hops[m] = 2;
    }
  }

  /**
   * The pages a query matched, as a mask over the last scene's nodes in order (1 matches); null clears it.
   * Matches are lit at 70% and the rest recedes. Kept by key, so it survives the next `setScene`.
   */
  async setQueryMatch(mask: Uint8Array | null): Promise<void> {
    await this.ready;
    this.queryKeys = mask ? new Set(this.keys.filter((_, i) => mask[i])) : null;
    this.light();
  }

  /** The same by key, for a caller that has the pages' ids and not the scene's order. */
  async setQueryMatchKeys(keys: Iterable<string> | null): Promise<void> {
    await this.ready;
    this.queryKeys = keys ? new Set(keys) : null;
    this.light();
  }

  /** Pinned pages, as indexes into the last scene's nodes: drawn at full strength whatever is focused. */
  async setPins(nodes: number[]): Promise<void> {
    await this.ready;
    this.pinKeys = new Set(nodes.flatMap((i) => (this.keys[i] !== undefined ? [this.keys[i]!] : [])));
    this.light();
  }

  /** The same by key. */
  async setPinKeys(keys: string[]): Promise<void> {
    await this.ready;
    this.pinKeys = new Set(keys);
    this.light();
  }

  private get threadsOnFocus(): boolean {
    // Every link is drawn at rest (owner: a graph with no lines read as broken); only a scene too busy
    // to read as lines waits for a page to be pointed at. The graph holds each link twice, its core and its glow.
    return (this.opts.threads ?? (this.opts.compact || (this.graph?.size ?? 0) <= BUSY_EDGES * 2 ? "always" : "focus")) === "focus";
  }

  /** The threads a light travels along: the lit page's, or the heaviest in view, never one not yet written. */
  private chooseFlow(): void {
    const graph = this.graph;
    if (!graph || this.still) return;
    const focus = this.focus();
    if (this.threadsOnFocus && !focus) {
      this.flowEdges = [];
      return;
    }
    const out: GraphCanvas["flowEdges"] = [];
    graph.forEachEdge((key, a, source, target) => {
      if (a.role !== "core" || (a.since && a.since > this.moment)) return;
      if (focus && source !== focus && target !== focus) return;
      const seed = [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
      // Each light in its thread's own colour, made from the page that wrote the link.
      const { look } = this.opts;
      const tint = (graph.getNodeAttribute(source, "color") as string) ?? look.edge;
      out.push({ key, source, target, curvature: a.curvature as number, color: INKS.light(look, tint), phase: (seed % 1000) / 1000, speed: 0.12 + ((seed >> 10) % 100) / 1000 });
    });
    out.sort((x, y) => (graph.getEdgeAttribute(y.key, "size") as number) - (graph.getEdgeAttribute(x.key, "size") as number));
    this.flowEdges = out.slice(0, focus ? FLOWING / 2 : FLOWING);
  }

  /** One frame of the light along the threads: a small soft point gliding from the page that wrote each link. */
  private flow(time: number): void {
    if (this.killed) return;
    this.flowFrame = requestAnimationFrame((t) => this.flow(t));
    const sigma = this.sigma;
    if (!sigma || document.hidden) return;
    const ctx = this.sized(this.flowLayer);
    if (!ctx) return;
    const { width, height } = sigma.getDimensions();
    ctx.clearRect(0, 0, width, height);
    if (sigma.getCamera().isAnimated() && sigma.getSetting("hideEdgesOnMove")) return;
    const focus = this.focus();
    for (const f of this.flowEdges) {
      const s = sigma.getNodeDisplayData(f.source);
      const t = sigma.getNodeDisplayData(f.target);
      if (!s || !t || s.hidden || t.hidden) continue;
      const a = sigma.framedGraphToViewport(s);
      const b = sigma.framedGraphToViewport(t);
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 18) continue;
      // The same pace on every thread, in pixels, so a long link is not a fast one.
      const k = ((time / 1000) * (f.speed * 260) / length + f.phase) % 1;
      const p = curvePoint(a, b, f.curvature, k);
      if (p.x < -8 || p.y < -8 || p.x > width + 8 || p.y > height + 8) continue;
      const fade = Math.sin(Math.PI * k);
      const r = focus ? 2.2 : 1.6;
      const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 4);
      lightStops(glow, this.opts.look, f.color, fade);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** A layer canvas matched to the view and the screen's pixels, its context ready to draw in view pixels. */
  private sized(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
    const sigma = this.sigma;
    if (!sigma) return null;
    const { width, height } = sigma.getDimensions();
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    const ctx = canvas.getContext("2d");
    ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
    return ctx;
  }

  private reduceNode(key: string, data: SceneNode & Record<string, unknown>): Partial<NodeDisplayData> {
    const out: Partial<NodeDisplayData> & Record<string, unknown> = { ...data, size: (data.size as number) * this.sizeScale };
    const { look } = this.opts;
    if (data.born && data.born > this.moment) return { ...out, hidden: true };
    if (data.ai && data.aiAt && data.aiAt > this.moment) out.ringColor = INKS.rim(look, data.color);
    if (data.dust) out.color = mix(data.color, look.canvas, look.dust);
    // Changed lately: a deeper cut of its colour and a size up.
    if (data.glow) {
      out.color = INKS.lately(look, data.color);
      out.size = Math.max(out.size as number, 3.2 * this.sizeScale);
      out.zIndex = 3;
    }
    if (data.root) out.zIndex = 4;
    // Just arrived in a replay: drawn deeper and a touch larger for a moment.
    if (this.fresh && data.born && this.moment - data.born < this.fresh) {
      out.color = INKS.fresh(look, data.color);
      out.size = (out.size as number) * 1.5;
      out.zIndex = 4;
    }
    if (this.fading) {
      // The focus gradient: full at the focus and its pins, then fading by links away, down to a grey field.
      const s = this.strength[this.index.get(key) ?? -1] ?? 1;
      if (s < 1) {
        out.color = strengthColour((data.dust ? mix(data.color, look.canvas, look.dust) : data.color) as string, s, look.dimmed);
        out.haloColor = strengthColour(((data.haloColor as string | undefined) ?? data.color) as string, s, look.dimmed);
        out.fillColor = strengthColour(((data.fillColor as string | undefined) ?? data.color) as string, s, look.dimmed);
        out.ringColor = s > 0.4 ? mix((out.ringColor ?? data.color) as string, look.dimmed, s) : look.dimmed;
      }
      out.zIndex = s >= 0.4 ? 3 : 0;
    }
    // A record held takes the claret wash; a page held keeps its colour, the selection's wash and edge round it (drawHover).
    if (key === this.selected && data.mark) {
      out.color = look.select;
      out.fillColor = look.record;
    }
    if (key === this.selected || key === this.cursor) {
      out.highlighted = true;
      out.held = true;
      out.zIndex = 5;
    }
    return out;
  }

  private reduceEdge(key: string, data: SceneEdge & Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...data };
    if (data.since && data.since > this.moment) return { ...out, hidden: true };
    const g = this.graph!;
    const focus = this.focus();
    const glow = data.role === "glow";
    const { look } = this.opts;
    if (this.threadsOnFocus) {
      // Hidden until a page is focused or hovered; then its own, and a chosen page's kept as a faint trace.
      const own = (n: string | null) => n !== null && (g.source(key) === n || g.target(key) === n);
      if (!own(focus)) {
        if (glow || !own(this.selected)) return { ...out, hidden: true };
        out.color = premultiply(withAlpha(this.opts.look.edge, 0.3));
        return out;
      }
    } else if (!this.dim) return out;
    const lit = g.source(key) === focus || g.target(key) === focus;
    if (!lit) {
      // The rest falls back: plain threads go, typed ones stay as a faint trace.
      out.hidden = glow || !data.typed;
      out.color = premultiply(withAlpha(look.edge, 0.14));
      return out;
    }
    // The threads that matter just now: their page's colour, deeper and stronger (INKS).
    const tint = (g.getNodeAttribute(g.source(key), "color") as string) ?? look.edge;
    out.color = premultiply(glow ? INKS.litShading(look, tint, data.typed as boolean | undefined) : INKS.lit(look, tint));
    out.size = glow ? (data.size as number) * 1.15 : LIT_THREAD;
    out.zIndex = glow ? 1 : 4;
    return out;
  }

  /** Every name, placed in one pass after each frame so that none overprints another or runs off the view. */
  private placeNames(): void {
    const sigma = this.sigma;
    if (!sigma) return;
    const ctx = this.sized(this.inkLayer);
    if (!ctx) return;
    const { look, compact } = this.opts;
    const { width, height } = sigma.getDimensions();
    ctx.clearRect(0, 0, width, height);
    // What floats over the view (its buttons, key, card, time strip) is taken before any name is placed.
    const taken: Box[] = this.reserved();
    const inside = (b: Box) => b[0] >= 4 && b[1] >= 4 && b[2] <= width - 4 && b[3] <= height - 4;
    // Every mark drawn on the view: no name sits on one but its own page's (placement.ts).
    const marks = this.markGrid(width, height);
    const free = (b: Box, own?: string) => isClear(b, taken, marks, inside, own);
    const size = compact ? 11 : 12;
    const short = (text: string, max = LONGEST) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}\u2026` : text);
    // A name already on the view is never drawn twice (a folder's page beside its branch's place, two pages of one title).
    const named = new Set<string>();

    // A page's name by its role: focused 15px 700 with a halo, a hub 13px 600,
    // a page 12px 400. Beside it: to its right, or its left where the right is taken or runs off the view.
    interface Prepared {
      text: string;
      font: string;
      ink: string;
      strong: boolean;
      pad: number;
      h: number;
      px: number;
      spots: LabelBox[];
    }
    const prepared = new Map<string, Prepared>();
    const prepare = (key: string, strong: boolean): Prepared | null => {
      const cached = prepared.get(key);
      if (cached) return cached;
      const d = sigma.getNodeDisplayData(key);
      if (!d || d.hidden || !d.label) return null;
      const p = sigma.framedGraphToViewport(d);
      const r = sigma.scaleSize(d.size);
      const hub = (this.degrees[this.index.get(key) ?? -1] ?? 0) >= HUB_DEGREE;
      const px = strong ? size + 3 : hub ? size + 1 : size;
      const text = short(d.label, LABEL_MAX);
      ctx.font = `${strong ? 700 : hub ? 600 : 400} ${px}px ${this.family}`;
      const w = ctx.measureText(text).width;
      const pad = strong ? 6 : 2;
      const h = px + (strong ? 10 : 4);
      const across = w + pad * 2;
      const centred = Math.min(Math.max(p.x - across / 2, 4), width - 4 - across);
      const spots: LabelBox[] = [
        [p.x + r + 5, p.y - h / 2, p.x + r + 5 + across, p.y + h / 2],
        [p.x - r - 5 - across, p.y - h / 2, p.x - r - 5, p.y + h / 2],
        ...(strong
          ? ([
              [centred, p.y - r - 6 - h, centred + across, p.y - r - 6],
              [centred, p.y + r + 6, centred + across, p.y + r + 6 + h],
            ] as LabelBox[])
          : []),
      ];
      const out: Prepared = { text, font: ctx.font, ink: strong ? look.ink : withAlpha(look.ink, hub ? 0.9 : 0.8), strong, pad, h, px, spots };
      prepared.set(key, out);
      return out;
    };
    const draw = (pre: Prepared, box: LabelBox) => {
      const mid = (box[1] + box[3]) / 2;
      ctx.font = pre.font;
      // The paper halo: a wide stroke of the ground under the ink, heavier on the focused name.
      ctx.lineJoin = "round";
      ctx.lineWidth = pre.strong ? 5 : 3;
      ctx.strokeStyle = look.halo;
      ctx.strokeText(pre.text, box[0] + pre.pad, mid + pre.px / 3);
      ctx.fillStyle = pre.ink;
      named.add(pre.text);
      ctx.fillText(pre.text, box[0] + pre.pad, mid + pre.px / 3);
    };

    // 0. A record's mark inside its tile, once the tile can hold two letters at the canon's 11px floor: the ink,
    // sunk while another is lit.
    ctx.textAlign = "center";
    for (const [key, mark] of this.marks) {
      const d = sigma.getNodeDisplayData(key);
      if (!d || d.hidden) continue;
      const r = sigma.scaleSize(d.size);
      if (r < 9) continue;
      const p = sigma.framedGraphToViewport(d);
      if (p.x < -r || p.y < -r || p.x > width + r || p.y > height + r) continue;
      const px = Math.min(13, Math.max(11, Math.round(r)));
      ctx.font = `700 ${px}px ${this.family}`;
      ctx.fillStyle = this.fading && (this.strength[this.index.get(key) ?? -1] ?? 1) < 0.4 ? look.muted : look.ink;
      ctx.fillText(mark, p.x, p.y + px / 3);
    }
    ctx.textAlign = "start";

    // 1. The page pointed at, focused or chosen by the keyboard: its name always.
    const essential = [this.hovered, this.selected, this.cursor].filter((k, i, all): k is string => !!k && all.indexOf(k) === i);
    for (const k of essential) {
      const pre = prepare(k, true);
      if (!pre) continue;
      const box = pre.spots.find((b) => free(b, k)) ?? pre.spots.find(inside);
      if (!box) continue;
      taken.push(box);
      draw(pre, box);
    }

    // 2. Places: spaces always, a branch once its disc is big enough on screen to be a place of its own.
    const places = this.placePlaces(taken, inside, named, marks);

    // 3. Pages: at most LABEL_BUDGET names in the view in all, the highest priority first (degree x nearness
    // to the focus x query match), a collision skipped. A small disc earns its name only once the reader has
    // zoomed to it, unless it is forced or something is in focus.
    const budget = (compact ? 18 : LABEL_BUDGET) - essential.length - places;
    if (budget > 0) {
      const pool = this.fading
        ? this.keys.filter((k, i) => this.strength[i]! >= 0.4 && this.nameable.has(k)).sort((a, b) => this.degrees[this.index.get(b)!]! - this.degrees[this.index.get(a)!]!).slice(0, 600)
        : this.nameOrder.slice(0, 900);
      const candidates = [];
      for (const key of pool) {
        if (essential.includes(key)) continue;
        const d = sigma.getNodeDisplayData(key);
        if (!d || d.hidden || (!this.fading && !d.forceLabel && sigma.scaleSize(d.size) < (compact ? 3 : 7.5))) continue;
        const i = this.index.get(key) ?? -1;
        const priority =
          labelPriority({ degree: this.degrees[i] ?? 0, hops: this.focused ? (this.hops[i]! >= 0 ? this.hops[i]! : Infinity) : null, match: this.queryKeys ? this.queryKeys.has(key) : null }) *
          (d.forceLabel ? 1000 : 1) *
          (this.pinKeys.has(key) ? 50 : 1);
        candidates.push({ key, priority, spots: () => prepare(key, false)?.spots ?? [] });
      }
      for (const placed of placeGreedy(candidates, taken, { budget, fits: (b) => isClear(b, [], marks, inside) })) {
        const pre = prepared.get(placed.key);
        if (pre) draw(pre, placed.box);
      }
    }

    // 4. Typed links' names, at their middles, while their page is lit.
    if (this.dim && this.graph) {
      const focus = this.focus();
      ctx.font = `600 12px ${this.family}`;
      this.graph.forEachEdge((key, a, source, target) => {
        if (a.role !== "core" || !a.typed || !a.label || (source !== focus && target !== focus)) return;
        const s = sigma.getNodeDisplayData(source);
        const t = sigma.getNodeDisplayData(target);
        if (!s || !t || s.hidden || t.hidden) return;
        const ps = sigma.framedGraphToViewport(s);
        const pt = sigma.framedGraphToViewport(t);
        // A short thread's name would sit on its pages: the card names it instead.
        if (Math.hypot(pt.x - ps.x, pt.y - ps.y) < 90) return;
        const m = curvePoint(ps, pt, a.curvature as number, 0.5);
        const text = short(a.label as string);
        const w = ctx.measureText(text).width;
        const box: Box = [m.x - w / 2 - 5, m.y - 9, m.x + w / 2 + 5, m.y + 9];
        if (!free(box)) return;
        taken.push(box);
        roundRect(ctx, box[0], box[1], box[2] - box[0], 18, 9);
        ctx.fillStyle = look.halo;
        ctx.fill();
        ctx.fillStyle = look.muted;
        ctx.fillText(text, box[0] + 5, m.y + 4);
      });
    }
  }

  /**
   * Every mark on the view a name may not sit on, by key, in the view's pixels: pages, clusters and records, not dust
   * (a pale field a name may cross) and not what is hidden at this moment or off the view.
   */
  private markGrid(width: number, height: number): MarkGrid {
    const sigma = this.sigma!;
    const grid = new MarkGrid();
    this.graph?.forEachNode((key, a) => {
      if (a.dust) return;
      const d = sigma.getNodeDisplayData(key);
      if (!d || d.hidden) return;
      const p = sigma.framedGraphToViewport(d);
      const r = sigma.scaleSize(d.size);
      const half = r;
      if (p.x + half < 0 || p.y + half < 0 || p.x - half > width || p.y - half > height) return;
      grid.add(key, [p.x - half, p.y - half, p.x + half, p.y + half]);
    });
    return grid;
  }

  /** The boxes, in the view's pixels, of what the screen lays over it (`data-graph-reserve` in the view's stage). */
  private reserved(): Box[] {
    return reservedBoxes(this.opts.container);
  }

  /** The HTML names of places, placed against what is already taken; sizes read once, together, per new label. */
  private placePlaces(taken: Box[], inside: (b: Box) => boolean, named: Set<string>, marks: MarkGrid): number {
    const sigma = this.sigma!;
    const order = [...this.sceneLabels].sort((a, b) => a.tier - b.tier || (b.count ?? 0) - (a.count ?? 0));
    const radiusOnScreen = (l: SceneLabel) => (l.radius ? Math.abs(sigma.graphToViewport({ x: l.x + l.radius, y: l.y }).x - sigma.graphToViewport({ x: l.x, y: l.y }).x) : Infinity);
    const wanted = order.filter((l) => l.tier === 0 || l.circle !== undefined || (!this.opts.compact && (l.radius === undefined || radiusOnScreen(l) >= (l.tier === 1 ? 40 : 70))));
    // Reading a size after writing a position forces a layout per label, which at 50,000 pages is seconds.
    for (const l of wanted) {
      if (this.labelEls.has(l.key)) continue;
      const el = document.createElement("div");
      el.className = "lib-graph-label";
      el.dataset.tier = String(l.tier);
      // Typographic role (graph-labels.css): a space is small caps, a branch a region in italic.
      el.dataset.role = l.tier === 0 ? "space" : "region";
      if (l.kind) {
        // A space's kind, as a glyph before its name (graph-labels.css draws it).
        el.dataset.kind = l.kind;
        const g = document.createElement("i");
        g.className = "lib-graph-kind";
        g.setAttribute("aria-hidden", "true");
        el.appendChild(g);
      }
      el.appendChild(document.createTextNode(shortName(l.text)));
      if (l.count !== undefined) {
        const c = document.createElement("span");
        c.textContent = l.count.toLocaleString("en-GB");
        el.appendChild(c);
      }
      this.labelLayer.appendChild(el);
      this.labelEls.set(l.key, el);
    }
    // Every size still unknown (a new name, or every name once the faces have loaded), read together after the writes.
    const unmeasured = wanted.filter((l) => !this.labelSizes.has(l.key)).map((l) => [l.key, this.labelEls.get(l.key)!] as const);
    for (const [key, el] of unmeasured) this.labelSizes.set(key, [el.offsetWidth, el.offsetHeight]);
    const shown = new Set<string>();
    for (const l of wanted) {
      if (this.dim && l.tier > 0) continue;
      const text = shortName(l.text);
      // Two spaces may share a name (each person's Personal): each circle keeps its own.
      if (named.has(text) && l.circle === undefined) continue;
      const el = this.labelEls.get(l.key)!;
      const [w, h] = this.labelSizes.get(l.key) ?? [l.text.length * 8, 18];
      const p = sigma.graphToViewport({ x: l.x, y: l.y });
      // On its point (above it, for a rim name), else just above or below it; a place clear of every name and every
      // mark but its own cluster's, or none.
      const at = (top: number): Box => [p.x - w / 2 - 4, top - 2, p.x + w / 2 + 4, top + h + 2];
      const tops = l.rim ? [p.y - h - 4, p.y - 2 * h - 8] : [p.y - h / 2, p.y - h - 6, p.y + 6];
      // Every circle is named (a space is a place on the map): its rim first, then inside it or just under it, over pages if
      // nothing clearer is left; on a phone, where circles crowd, that is often the only place there is.
      const across = l.circle !== undefined ? Math.abs(sigma.graphToViewport({ x: l.x + l.circle, y: l.y }).x - p.x) : 0;
      const within = l.circle !== undefined ? [p.y + across - h / 2, p.y + 6, p.y + 2 * across - h - 6, p.y + 2 * across + 4, p.y + across + 4, p.y + across - h - 4] : [];
      // Then the same, a half-name to either side, and at last over pages (never over another name or a control).
      const nudged = (box: Box, dx: number): Box => [box[0] + dx, box[1], box[2] + dx, box[3]];
      const around = [...tops, ...within].map(at).flatMap((b) => [nudged(b, -w / 2), nudged(b, w / 2)]);
      const box =
        firstClear(tops.map(at), taken, marks, inside, l.key) ??
        (l.circle !== undefined
          ? (firstClear(within.map(at), taken, marks, inside, l.key) ??
            firstClear(around, taken, marks, inside, l.key) ??
            firstClear([...[...tops, ...within].map(at), ...around], taken, new MarkGrid(), inside, l.key))
          : null);
      if (!box) continue;
      const top = box[1] + 2;
      taken.push(box);
      named.add(text);
      shown.add(l.key);
      el.style.transform = `translate(${Math.round(box[0] + 4)}px, ${Math.round(top)}px)`;
    }
    for (const [key, el] of this.labelEls) {
      const on = shown.has(key) ? "true" : "false";
      if (el.dataset.shown !== on) el.dataset.shown = on;
    }
    return shown.size;
  }

  /** The regions under the map, redrawn with every frame so they move with the camera. */
  private drawRegions(): void {
    const sigma = this.sigma;
    if (!sigma) return;
    const ctx = this.sized(this.regionLayer);
    if (!ctx) return;
    const { width, height } = sigma.getDimensions();
    ctx.clearRect(0, 0, width, height);
    const { look } = this.opts;
    const fade = this.dim ? 0.4 : 1;
    for (const region of this.regions) {
      const c = sigma.graphToViewport({ x: region.x, y: region.y });
      const edge = sigma.graphToViewport({ x: region.x + region.r, y: region.y });
      const r = Math.abs(edge.x - c.x);
      if (r < 6 || c.x + r < 0 || c.x - r > width || c.y + r < 0 || c.y - r > height) continue;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      // A space's territory is a whisper of its colour over the white; it falls back with everything else while a page is lit.
      if (region.filled) {
        const glow = ctx.createRadialGradient(c.x, c.y, r * 0.2, c.x, c.y, r);
        glow.addColorStop(0, withAlpha(region.color, look.territory.middle * fade));
        glow.addColorStop(1, withAlpha(region.color, look.territory.edge * fade));
        ctx.fillStyle = glow;
        ctx.fill();
      }
      ctx.lineWidth = 1;
      ctx.lineCap = "round";
      ctx.setLineDash(region.kind ? OUTLINE[region.kind] : []);
      ctx.strokeStyle = withAlpha(region.color, (region.filled ? look.territory.line : look.territory.branch) * fade);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  kill(): void {
    this.killed = true;
    cancelAnimationFrame(this.flowFrame);
    this.sigma?.kill();
    this.sigma = null;
    for (const el of [this.labelLayer, this.regionLayer, this.inkLayer, this.flowLayer]) el.remove();
  }
}
