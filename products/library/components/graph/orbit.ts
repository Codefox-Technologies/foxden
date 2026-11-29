/**
 * The graph in three dimensions (the screen's 3D view, its default where WebGL2 is: `webgl.ts`): the same `Scene`
 * the map draws, lifted off the page and turned in the hand. three.js on WebGL, loaded only when 3D is chosen.
 *
 * Nothing is laid out again. Every page keeps its x and y and takes a depth inside the regions that hold it: each
 * space's territory (and each product's disc) becomes a globe, each big branch a globe inside it, so the tree still
 * reads as places inside places, and a page's depth comes from its own id, so the same graph always lifts the same
 * way (`lift`).
 *
 * Pages are rounded cubes, lit like an object on a desk: a doc a cube, a
 * file a slab, an interactive page a tablet (`PROPORTIONS`), sized by its links as the map sizes its discs. A soft
 * room for an environment, a warm key light from the upper left, a sky-and-ground fill, clearcoat and a rim; what is
 * far sinks into the stage's colour. The cubes come in tiers (`planTiers`), so 50,000 pages still turn smoothly: the
 * focus, its neighbours and the biggest are fully modelled, the rest plainer, past 20,000 a flat mark shaded as a
 * cube, and on a busy graph the dust as single pixels. An agent's page carries a thin bright edge on its bevels.
 *
 * It has a personality, all of it still under reduced motion: each cube breathes on its own phase; they drop in by
 * space on arrival; the camera flies to a page on a critically damped spring and turns slowly once the reader has
 * been idle; the page in focus lifts, grows a touch and glows, with a soft halo (claret for the selection, its own
 * colour for the one pointed at), and tilts toward the pointer.
 *
 * What the map draws over and under its marks is drawn here the same way (`canvas.ts`): the territories as each
 * globe's silhouette, every name by the map's pass in the map's order, a thread as sigma's curve in the view's pixels
 * (hidden at rest on the full screen; the page in focus's threads in their colour), the light travelling along it.
 * Focus and query recede the rest as the map does (`gradient.ts`).
 *
 * Drag turns it, the wheel comes closer, a right drag (or two fingers) pans.
 */
import type * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { bodyFamily, curvePoint, INKS, lightStops, LONGEST, reservedBoxes, roundRect, type CanvasOptions, type Scene, type SceneEdge, type SceneLabel, type SceneNode, type SceneRegion } from "./canvas";
import { nodeStrength, STRENGTH, strengthColour } from "./gradient";
import { HUB_DEGREE } from "./labels";
import { overlaps, type Box } from "./placement";
import { fromOklch, mix, oklch, premultiply, rgba, withAlpha } from "./palette";

/** The camera's field of view, top to bottom, in degrees. */
const FOV = 50;
/** How far a thread bows, as the map draws it (`canvas.ts`, unset curvature). */
const CURVATURE = 0.18;
/** The pieces a thread's curve is drawn in. */
const SEGMENTS = 18;
/** Past this many threads, threads draw without a glow, as on the map. */
const BUSY_EDGES = 3_000;
/** The most threads a light travels along at once. */
const FLOWING = 220;
/** How much of a far page's colour sinks into the stage: the one cue depth adds besides size. */
const FAR_SINK = 0.4;
/** A cube's edge for a mark the map would draw at radius 1px, at the framed distance: about a disc's area. */
const SIDE = 1.45;
/** The most fully modelled cubes: the focus, its neighbours, the biggest. Fewer on a busy graph. */
export const NEAR_CAP = 1_500;
export const NEAR_CAP_BUSY = 800;
/** Past this many nodes the graph is busy: dust as single pixels, fewer modelled cubes. */
export const BUSY_NODES = 5_000;
/** Past this many nodes the plainer tier is a flat mark shaded as a cube rather than a cube. */
export const CUBE_LIMIT = 20_000;
/** How long the reader may be idle before it turns by itself again, and how fast. */
const IDLE_MS = 20_000;
const AUTO_SPEED = 0.3;
/** The camera's spring (critically damped), and the focus's lift and the hover's tilt. */
const FLY_OMEGA = 9;
const LIFT_OMEGA = 9;
const TILT_OMEGA = 18;
const TILT = (12 * Math.PI) / 180;
/** The entrance: each cube's fall, and the whole arrival, in seconds. */
const DROP = 0.48;
const ARRIVAL = 0.9;
/** A page arriving as the time control plays: how long its pop lasts (ms), and the most that pop at once. */
const POP_MS = 620;
const POPPING = 400;

/** A seeded number in [0, 1) from a key, so a page's depth is the same every time. */
export function hash(key: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

const regionKey = (r: SceneRegion) => `${r.x},${r.y},${r.r}`;

/**
 * Each node's depth, and each region's middle. A region sits inside the smallest bigger region that holds
 * it, at a depth that keeps its globe inside its parent's; a node sits inside the smallest region that
 * holds its point, anywhere on the chord through that globe, so a branch's pages fill its globe evenly.
 * A cluster sits at its globe's middle; anything outside every region, on the plane.
 */
export function lift(nodes: SceneNode[], regions: SceneRegion[]): { z: Float32Array; regionZ: Map<string, number> } {
  const sorted = [...regions].sort((a, b) => b.r - a.r);
  const regionZ = new Map<string, number>();
  const inside = (x: number, y: number, r: SceneRegion, pad = 0) => (x - r.x) ** 2 + (y - r.y) ** 2 <= (r.r - pad) ** 2 + 1e-6;
  sorted.forEach((r, k) => {
    let parent: SceneRegion | undefined;
    for (let j = k - 1; j >= 0; j--) if (sorted[j]!.r > r.r && inside(r.x, r.y, sorted[j]!, r.r)) parent = sorted[j];
    if (!parent) return regionZ.set(regionKey(r), 0);
    const half = Math.sqrt(Math.max(0, (parent.r - r.r) ** 2 - (r.x - parent.x) ** 2 - (r.y - parent.y) ** 2));
    regionZ.set(regionKey(r), regionZ.get(regionKey(parent))! + (hash(regionKey(r), 5) * 2 - 1) * half * 0.9);
  });
  const smallestFirst = [...sorted].reverse();
  const z = new Float32Array(nodes.length);
  nodes.forEach((n, i) => {
    const ball = smallestFirst.find((r) => inside(n.x, n.y, r));
    if (!ball) return;
    const middle = regionZ.get(regionKey(ball))!;
    if (n.cluster) return void (z[i] = middle);
    const half = Math.sqrt(Math.max(0, ball.r * ball.r - (n.x - ball.x) ** 2 - (n.y - ball.y) ** 2));
    z[i] = middle + (hash(n.key, 3) * 2 - 1) * half * 0.92;
  });
  return { z, regionZ };
}

/**
 * Room between the cubes. `lift` puts each page at a random depth inside its globe, which leaves some cubes inside their
 * neighbours and others far from any. This is the standard fix for node overlap in a force layout (a collision force, as
 * d3-force's `forceCollide` does, with a spatial hash so a pass is linear in the nodes): every mark is a sphere of its
 * own radius, any two closer than the sum of their radii are pushed apart along the line between them, and the result is
 * held inside the globe that held it. A few passes of a soft push (never the whole overlap at once) settle it without
 * jitter, and nothing is random: the same graph always settles the same way. `radius` is in graph units, 0 for a mark
 * that takes no room (dust at its smallest, a hidden page).
 */
export function relax(
  nodes: SceneNode[],
  z: Float32Array,
  regions: SceneRegion[],
  regionZ: Map<string, number>,
  radius: Float32Array,
  passes = 16,
): { x: Float32Array; y: Float32Array; z: Float32Array } {
  const n = nodes.length;
  const x = Float32Array.from(nodes, (p) => p.x);
  const y = Float32Array.from(nodes, (p) => p.y);
  const zz = Float32Array.from(z);
  // The smallest globe that holds each page, and a little slack past its skin.
  const smallestFirst = [...regions].sort((a, b) => a.r - b.r);
  const ball = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (nodes[i]!.cluster) continue;
    const k = smallestFirst.findIndex((r) => (nodes[i]!.x - r.x) ** 2 + (nodes[i]!.y - r.y) ** 2 <= r.r * r.r + 1e-6);
    ball[i] = k;
  }
  let widest = 0;
  for (let i = 0; i < n; i++) widest = Math.max(widest, radius[i]!);
  if (widest <= 0) return { x, y, z: zz };
  const cell = widest * 2;
  for (let pass = 0; pass < passes; pass++) {
    const grid = new Map<number, number[]>();
    const keyOf = (cx: number, cy: number, cz: number) => (cx * 73856093) ^ (cy * 19349663) ^ (cz * 83492791);
    for (let i = 0; i < n; i++) {
      if (radius[i]! <= 0) continue;
      const k = keyOf(Math.floor(x[i]! / cell), Math.floor(y[i]! / cell), Math.floor(zz[i]! / cell));
      const bucket = grid.get(k);
      if (bucket) bucket.push(i);
      else grid.set(k, [i]);
    }
    let moved = 0;
    for (let i = 0; i < n; i++) {
      const ri = radius[i]!;
      if (ri <= 0) continue;
      const cx = Math.floor(x[i]! / cell);
      const cy = Math.floor(y[i]! / cell);
      const cz = Math.floor(zz[i]! / cell);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++) {
            const bucket = grid.get(keyOf(cx + dx, cy + dy, cz + dz));
            if (!bucket) continue;
            for (const j of bucket) {
              if (j <= i) continue;
              const need = ri + radius[j]!;
              let vx = x[j]! - x[i]!;
              let vy = y[j]! - y[i]!;
              let vz = zz[j]! - zz[i]!;
              let d = Math.hypot(vx, vy, vz);
              if (d >= need) continue;
              if (d < 1e-6) {
                // Exactly on top of one another: a fixed direction from the pair's own seeds.
                const a = hash(nodes[i]!.key, 29) * Math.PI * 2;
                const b = hash(nodes[j]!.key, 31) * Math.PI - Math.PI / 2;
                vx = Math.cos(a) * Math.cos(b);
                vy = Math.sin(a) * Math.cos(b);
                vz = Math.sin(b);
                d = 1;
              }
              const push = ((need - d) / d) * 0.5 * 0.85;
              x[i] = x[i]! - vx * push;
              y[i] = y[i]! - vy * push;
              zz[i] = zz[i]! - vz * push;
              x[j] = x[j]! + vx * push;
              y[j] = y[j]! + vy * push;
              zz[j] = zz[j]! + vz * push;
              moved++;
            }
          }
    }
    // Held in its globe.
    for (let i = 0; i < n; i++) {
      const b = ball[i]!;
      if (b < 0 || radius[i]! <= 0) continue;
      const r = smallestFirst[b]!;
      const mz = regionZ.get(regionKey(r)) ?? 0;
      const vx = x[i]! - r.x;
      const vy = y[i]! - r.y;
      const vz = zz[i]! - mz;
      const d = Math.hypot(vx, vy, vz);
      const limit = r.r * 1.08;
      if (d > limit) {
        const k = limit / d;
        x[i] = r.x + vx * k;
        y[i] = r.y + vy * k;
        zz[i] = mz + vz * k;
      }
    }
    if (!moved) break;
  }
  return { x, y, z: zz };
}

/** The camera that shows every node: aimed at their middle, as far back as their widest reach needs. */
export function fitView(nodes: SceneNode[], z: Float32Array, width: number, height: number): { target: [number, number, number]; distance: number } {
  if (!nodes.length) return { target: [0, 0, 0], distance: 1000 };
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const n of nodes) {
    x0 = Math.min(x0, n.x);
    x1 = Math.max(x1, n.x);
    y0 = Math.min(y0, n.y);
    y1 = Math.max(y1, n.y);
  }
  const tx = (x0 + x1) / 2;
  const ty = (y0 + y1) / 2;
  let reach = 1;
  nodes.forEach((n, i) => (reach = Math.max(reach, Math.hypot(n.x - tx, n.y - ty, z[i]!))));
  // The narrower side of the view decides: a phone stands back further than a desk.
  const halfV = (FOV * Math.PI) / 360;
  const aspect = width > 0 && height > 0 ? width / height : 1;
  const half = Math.min(halfV, Math.atan(Math.tan(halfV) * aspect));
  return { target: [tx, ty, 0], distance: (reach / Math.sin(half)) * 1.04 };
}

/**
 * What a mark is drawn as: a shape says what kind of thing it is, as the colour says which space it is in (one meaning per
 * channel). A doc is a cube, a file a pyramid, an interactive page (an artifact) a coin standing on its edge, a record in
 * another product a gem (an octahedron), and a folded place (a cluster of pages) a sphere, as the globes of its territories
 * are. Width by height by depth are each form's proportions, in the unit box every geometry fits.
 */
export const FORMS = ["cube", "pyramid", "coin", "gem", "orb"] as const;
export type Form = (typeof FORMS)[number];
export const PROPORTIONS = { cube: [1, 1, 1], pyramid: [1, 1, 1], coin: [1, 1, 0.4], gem: [1, 1.15, 1], orb: [1, 1, 1] } as const satisfies Record<Form, readonly [number, number, number]>;
/** A scene node that says which kind of page it is (`buildScene` may carry it; absent is a doc). */
export type OrbitNode = SceneNode;
export const proportionsOf = (form: Form): readonly [number, number, number] => PROPORTIONS[form];
/** The form of a node (`KIND_CODES` in lib/graph/payload.ts for its kind): a record a gem, a cluster an orb, else by its kind. */
export function formOf(n: Pick<SceneNode, "pageKind" | "mark" | "cluster">): Form {
  if (n.mark) return "gem";
  if (n.cluster) return "orb";
  return n.pageKind === "file" ? "pyramid" : n.pageKind === "artifact" ? "coin" : "cube";
}

/** A machine that should be spared: few cores or little memory. Pixel ratio 1.5 at most, no clearcoat, plainer cubes only. */
export function isLowPower(nav: { hardwareConcurrency?: number; deviceMemory?: number } | undefined): boolean {
  if (!nav) return false;
  return (nav.hardwareConcurrency !== undefined && nav.hardwareConcurrency <= 4) || (nav.deviceMemory !== undefined && nav.deviceMemory <= 4);
}

export const TIER = { near: 0, far: 1, dust: 2 } as const;

/**
 * Which tier each node is drawn in. The near tier (fully modelled) holds what is kept (the focus and its
 * neighbours), then what is forced, lately changed or a local graph's page, then the biggest, up to its cap; the
 * rest is the far tier, drawn as plainer cubes, or past `CUBE_LIMIT` as flat marks (`boards`). On a busy graph dust
 * is single pixels. A low-power machine draws the far tier alone.
 */
export function planTiers(nodes: SceneNode[], opts: { low: boolean; keep?: ReadonlySet<string> }): { tier: Uint8Array; boards: boolean; cap: number } {
  const n = nodes.length;
  const busy = n > BUSY_NODES;
  const cap = opts.low ? 0 : busy ? NEAR_CAP_BUSY : NEAR_CAP;
  const keep = opts.keep ?? new Set<string>();
  const tier = new Uint8Array(n).fill(TIER.far);
  const candidates: number[] = [];
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!;
    if (busy && node.dust && !keep.has(node.key)) tier[i] = TIER.dust;
    else candidates.push(i);
  }
  const rank = (i: number) => {
    const node = nodes[i]!;
    return (keep.has(node.key) ? 1e6 : 0) + (node.forceLabel || node.glow || node.root ? 1e4 : 0) + node.size;
  };
  candidates.sort((a, b) => rank(b) - rank(a));
  for (let k = 0; k < Math.min(cap, candidates.length); k++) tier[candidates[k]!] = TIER.near;
  return { tier, boards: n > CUBE_LIMIT, cap };
}

/**
 * The arrival: when each node starts to fall (seconds) and from how high. By space, 120ms apart, and within one by
 * its seed over 300ms, squeezed so the whole arrival takes `ARRIVAL`; each falls one and a half times its globe's
 * radius (a globe being its space's territory, the biggest region that holds it).
 */
export function entrancePlan(nodes: SceneNode[], regions: SceneRegion[], fallback: number): { delay: Float32Array; height: Float32Array } {
  const spaces = regions.filter((r) => r.filled);
  const delay = new Float32Array(nodes.length);
  const height = new Float32Array(nodes.length);
  let most = 0;
  nodes.forEach((n, i) => {
    let at = -1;
    for (let k = 0; k < spaces.length; k++) {
      const r = spaces[k]!;
      if ((n.x - r.x) ** 2 + (n.y - r.y) ** 2 <= r.r * r.r + 1e-6 && (at < 0 || r.r > spaces[at]!.r)) at = k;
    }
    delay[i] = 0.12 * Math.max(0, at) + 0.3 * hash(n.key, 11);
    height[i] = 1.5 * (at >= 0 ? spaces[at]!.r : fallback);
    most = Math.max(most, delay[i]!);
  });
  const squeeze = most > 0 ? Math.min(1, (ARRIVAL - DROP) / most) : 1;
  for (let i = 0; i < delay.length; i++) delay[i] = delay[i]! * squeeze;
  return { delay, height };
}

/** How far above its rest a falling cube is, as a share of its fall, `t` from 0 to 1 of its drop: a fall and one small bounce. */
export function dropOffset(t: number): number {
  if (t >= 1) return 0;
  if (t <= 0) return 1;
  return Math.exp(-6 * t) * Math.cos(5 * t) * (1 - t);
}

/** A page's size while it pops in, `t` from 0 to 1 of its pop: out of nothing, past its size a little, and settled (ease-out-back). */
export function popScale(t: number): number {
  if (t >= 1) return 1;
  if (t <= 0) return 0;
  const c1 = 1.9;
  return 1 + (c1 + 1) * (t - 1) ** 3 + c1 * (t - 1) ** 2;
}

/**
 * One step of a critically damped spring toward `goal`, exact for any `dt` (so a slow frame never overshoots):
 * the offset decays as (e + (v + w e) t) e^(-w t). Returns the new position and velocity.
 */
export function springStep(x: number, v: number, goal: number, omega: number, dt: number): [number, number] {
  const e = x - goal;
  const k = Math.exp(-omega * dt);
  const c = v + omega * e;
  return [goal + (e + c * dt) * k, (v - omega * c * dt) * k];
}

/** What a node is drawn as this frame: the map's `reduceNode`, said for 3D. */
interface Drawn {
  /** In the map's pixels at the framed distance (its world size is this times `unit`). */
  size: number;
  hidden: boolean;
}

/** A colour as the GPU takes it: four 0..1 numbers, premultiplied (sigma's blend, `palette.ts`). */
function gl(colour: string, out: Float32Array, at: number): void {
  const [r, g, b, a] = rgba(premultiply(colour));
  out[at] = r / 255;
  out[at + 1] = g / 255;
  out[at + 2] = b / 255;
  out[at + 3] = a;
}

/** A fall and one small bounce (`dropOffset`), for the vertex shaders. */
const DROP_GLSL = /* glsl */ `
  float dropOffset(float t) { return t >= 1.0 ? 0.0 : t <= 0.0 ? 1.0 : exp(-6.0 * t) * cos(5.0 * t) * (1.0 - t); }
`;

// The lit cubes: three's standard and physical materials, with breathing, the arrival, a rim and an agent's bevel.
const CUBE_VERTEX_HEAD = /* glsl */ `
  uniform float uTime;
  uniform float uBreath;
  uniform float uEnter;
  uniform float uAgent;
  #ifdef USE_INSTANCING
  attribute vec4 aAnim;
  attribute float aLit;
  #endif
  varying vec3 vBox;
  varying float vAgent;
  varying float vLit;
  ${DROP_GLSL}
`;

const CUBE_PROJECT = /* glsl */ `
  vec4 mvPosition = vec4(transformed, 1.0);
  vBox = position;
  #ifdef USE_INSTANCING
    // Not arrived yet: nothing drawn.
    if (uEnter < aAnim.y) mvPosition.xyz = vec3(0.0);
    float phase = aAnim.x * 6.2831853;
    // A turn of three degrees either way, and a breath up and down, each on its own phase.
    float yaw = sin(uTime * 0.37 + phase * 1.7) * 0.0524 * uBreath;
    mvPosition.xz = mat2(cos(yaw), sin(yaw), -sin(yaw), cos(yaw)) * mvPosition.xz;
    mvPosition = instanceMatrix * mvPosition;
    float size = length(instanceMatrix[1].xyz);
    mvPosition.y += sin(uTime * 0.6 + phase) * 0.04 * size * uBreath;
    mvPosition.y += aAnim.z * dropOffset((uEnter - aAnim.y) / ${DROP.toFixed(2)});
    vAgent = aAnim.w;
    vLit = aLit;
  #else
    vAgent = uAgent;
    vLit = 1.0;
  #endif
  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;
`;

const CUBE_FRAGMENT_HEAD = /* glsl */ `
  uniform vec3 uRim;
  uniform float uRimK;
  uniform vec3 uEdge;
  uniform vec3 uRecede;
  varying vec3 vBox;
  varying float vAgent;
  varying float vLit;
`;

const CUBE_RIM = /* glsl */ `
  {
    // A rim where the surface turns away from the eye, half its own colour and half the light's.
    float facing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
    totalEmissiveRadiance += mix(diffuseColor.rgb, uRim, 0.5) * pow(1.0 - facing, 3.0) * uRimK;
    // An agent's page: a thin bright line along its bevels, where two of the box's coordinates reach its faces.
    vec3 b = abs(vBox) * 2.0;
    float second = max(min(b.x, b.y), min(max(b.x, b.y), b.z));
    totalEmissiveRadiance += uEdge * vAgent * smoothstep(0.9, 0.97, second);
  }
`;

// The far tier past `CUBE_LIMIT`: a flat mark facing the eye, shaded as a cube is lit (a bright top, a lit left, a
// darker right) with a bevel's highlight inside its edge. Colours arrive as the screen shows them (sRGB).
const BOARD_VERTEX = /* glsl */ `
  attribute vec2 corner;
  attribute vec3 aPos;
  attribute vec2 aExtent;
  attribute vec3 aColor;
  attribute vec4 aAnim;
  uniform vec2 uView;
  uniform float uFocal;
  uniform vec2 uFog;
  uniform float uEnter;
  varying vec2 vQ;
  varying vec2 vHalf;
  varying vec3 vColor;
  varying float vSink;
  ${DROP_GLSL}
  void main() {
    if (uEnter < aAnim.y || aExtent.y <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vec3 p = aPos;
    p.y += aAnim.z * dropOffset((uEnter - aAnim.y) / ${DROP.toFixed(2)});
    vec4 clip = projectionMatrix * viewMatrix * vec4(p, 1.0);
    vec2 halfPx = max(aExtent * uFocal / max(clip.w, 1e-3), vec2(1.0));
    vQ = corner;
    vHalf = halfPx;
    vColor = aColor;
    vSink = smoothstep(uFog.x, uFog.y, clip.w);
    gl_Position = clip + vec4(corner * (halfPx + 1.0) * 2.0 / uView * clip.w, 0.0, 0.0);
  }
`;

const BOARD_FRAGMENT = /* glsl */ `
  uniform vec4 uCanvas;
  uniform vec3 uLight;
  uniform float uSink;
  varying vec2 vQ;
  varying vec2 vHalf;
  varying vec3 vColor;
  varying float vSink;
  float roundedBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
  void main() {
    vec2 p = vQ * (vHalf + 1.0);
    float d = roundedBox(p, vHalf, min(vHalf.x, vHalf.y) * 0.36);
    float a = 1.0 - smoothstep(-0.75, 0.75, d);
    if (a < 0.01) discard;
    float top = smoothstep(0.2, 0.45, vQ.y);
    vec3 c = vColor * mix(vQ.x < 0.0 ? 0.84 : 0.66, 1.06, top);
    float bevel = (1.0 - smoothstep(0.0, 1.6, -d)) * (0.45 + 0.55 * max(vQ.y, 0.0));
    c = mix(c, uLight, bevel * 0.35);
    c = mix(c, uCanvas.rgb, vSink * uSink);
    gl_FragColor = vec4(c * a, a);
  }
`;

// Dust on a busy graph: single pixels in its pale colour, sinking with depth.
const DUST_VERTEX = /* glsl */ `
  attribute vec3 aColor;
  attribute float aShow;
  uniform float uPx;
  uniform vec2 uFog;
  uniform float uEnter;
  varying vec3 vColor;
  varying float vSink;
  void main() {
    if (aShow < 0.5 || uEnter < ${(ARRIVAL * 0.5).toFixed(2)}) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    vec4 clip = projectionMatrix * viewMatrix * vec4(position, 1.0);
    vColor = aColor;
    vSink = smoothstep(uFog.x, uFog.y, clip.w);
    gl_Position = clip;
    gl_PointSize = uPx;
  }
`;

const DUST_FRAGMENT = /* glsl */ `
  uniform vec4 uCanvas;
  uniform float uSink;
  varying vec3 vColor;
  varying float vSink;
  void main() { gl_FragColor = vec4(mix(vColor, uCanvas.rgb, vSink * uSink), 1.0); }
`;

// A thread: sigma's quadratic curve in the view's pixels between the two projected ends, a ribbon of its
// width; or, for the arrow pass, the head of a typed one at its target's face. Depth-tested against the cubes.
const EDGE_VERTEX = /* glsl */ `
  attribute vec2 along;
  attribute vec3 aFrom;
  attribute vec3 aTo;
  attribute vec4 aColor;
  attribute float aWidth;
  attribute float aTrim;
  uniform vec2 uView;
  uniform float uFit;
  uniform float uFocal;
  uniform float uCurve;
  uniform vec2 uFog;
  uniform float uArrow;
  varying vec4 vColor;
  varying float vAcross;
  varying float vHalf;
  varying float vSink;
  vec2 px(vec4 c) { return (c.xy / c.w * 0.5 + 0.5) * uView; }
  void main() {
    vec4 ca = projectionMatrix * viewMatrix * vec4(aFrom, 1.0);
    vec4 cb = projectionMatrix * viewMatrix * vec4(aTo, 1.0);
    if (ca.w <= 1e-3 || cb.w <= 1e-3 || aColor.a <= 0.0 || (uArrow > 0.5 && aTrim <= 0.0)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vec2 a = px(ca);
    vec2 b = px(cb);
    vec2 d = b - a;
    vec2 ctrl = (a + b) * 0.5 + vec2(-d.y, d.x) * uCurve;
    float t = along.x;
    // sigma's floor: no thread is drawn thinner than 1.7px, however far or fine.
    float width = max(1.7, aWidth * sqrt(uFit / max(mix(ca.w, cb.w, t), 1.0)));
    // A typed thread stops where its arrow begins, its arrow's tip at the target's face.
    vec2 endDir = normalize(b - ctrl + 1e-5);
    vec2 tip = b - endDir * aTrim * uFocal / cb.w;
    float head = width * 2.5;
    vec2 end = aTrim > 0.0 ? tip - endDir * head : b;
    vec2 p;
    if (uArrow > 0.5) {
      vec2 n = vec2(-endDir.y, endDir.x);
      p = along.y == 0.0 ? tip : end + n * along.y * width * 2.0;
      vAcross = 0.0;
      vHalf = 1.0;
    } else {
      float u = 1.0 - t;
      p = u * u * a + 2.0 * u * t * ctrl + t * t * end;
      vec2 tangent = normalize(2.0 * u * (ctrl - a) + 2.0 * t * (end - ctrl) + 1e-5);
      float halfW = width * 0.5 + 0.5;
      p += vec2(-tangent.y, tangent.x) * along.y * halfW;
      vAcross = along.y * halfW;
      vHalf = width * 0.5;
    }
    vColor = aColor;
    vSink = smoothstep(uFog.x, uFog.y, mix(ca.w, cb.w, t));
    float z = mix(ca.z / ca.w, cb.z / cb.w, t);
    gl_Position = vec4(p / uView * 2.0 - 1.0, z, 1.0);
  }
`;

const EDGE_FRAGMENT = /* glsl */ `
  uniform float uSink;
  varying vec4 vColor;
  varying float vAcross;
  varying float vHalf;
  varying float vSink;
  void main() {
    // sigma's feather: a pixel, inside the thread's edge.
    float a = 1.0 - smoothstep(vHalf - 1.0, vHalf, abs(vAcross));
    vec4 c = vColor * a * (1.0 - vSink * uSink * 0.6);
    if (c.a < 0.002) discard;
    gl_FragColor = c;
  }
`;

type Three = typeof THREE;
type Spring = [number, number];

/** The page in focus drawn on its own: lifted, a touch larger, glowing, with its halo; tilted toward the pointer. */
interface Hero {
  key: string | null;
  /** Its focus has gone: it settles back, then hands the page back to its tier. */
  leaving: boolean;
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  halo: THREE.Sprite;
  agent: { value: number };
  lift: Spring;
  tiltX: Spring;
  tiltY: Spring;
}

/** The renderer for 3D, with the methods `GraphView` and the screen call on the map's `GraphCanvas`. */
export class OrbitCanvas {
  private three: Three | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private world: THREE.Scene | null = null;
  private controls: OrbitControls | null = null;
  private keyLight: THREE.DirectionalLight | null = null;
  private env: THREE.Texture | null = null;
  private haloTexture: THREE.DataTexture | null = null;
  /** The fully modelled cube, and the plainer one; shared by the tiers and the heroes. */
  private nearGeometry: THREE.BufferGeometry[] = [];
  private farGeometry: THREE.BufferGeometry[] = [];
  /** One instanced mesh for each form in each tier (null where that tier holds none of it). */
  private nearMesh: Array<THREE.InstancedMesh | null> = [];
  private farMesh: Array<THREE.InstancedMesh | null> = [];
  /** Each node's form, as an index into `FORMS`. */
  private form: Uint8Array = new Uint8Array(0);
  private boardMesh: THREE.Mesh | null = null;
  private dustPoints: THREE.Points | null = null;
  private glowMesh: THREE.Mesh | null = null;
  private coreMesh: THREE.Mesh | null = null;
  private arrowMesh: THREE.Mesh | null = null;
  private heroes: { selected: Hero; hovered: Hero } | null = null;
  private uniforms: Record<string, THREE.IUniform> = {};
  /** Shared by every lit material: the clock, the breath, the arrival, the rim and the agent's edge. */
  private anim: Record<string, THREE.IUniform> = {};
  private labelLayer: HTMLDivElement;
  private regionLayer: HTMLCanvasElement;
  private inkLayer: HTMLCanvasElement;
  private flowLayer: HTMLCanvasElement;
  private scene: Scene | null = null;
  private nodes: OrbitNode[] = [];
  private edges: SceneEdge[] = [];
  private z: Float32Array = new Float32Array(0);
  private regionZ = new Map<string, number>();
  private index = new Map<string, number>();
  private adjacent = new Map<string, Set<string>>();
  private adjacency: number[][] = [];
  private strength: Float32Array = new Float32Array(0);
  private queryKeys: Set<string> | null = null;
  private pinKeys = new Set<string>();
  private drawn: Drawn[] = [];
  private tier: Uint8Array = new Uint8Array(0);
  private slot: Int32Array = new Int32Array(0);
  private boards = false;
  private seeds: Float32Array = new Float32Array(0);
  private arrival: { delay: Float32Array; height: Float32Array } = { delay: new Float32Array(0), height: new Float32Array(0) };
  private labelEls = new Map<string, HTMLDivElement>();
  private labelSizes = new Map<string, [number, number]>();
  private nameOrder: number[] = [];
  private flowEdges: Array<{ edge: number; color: string; phase: number; speed: number }> = [];
  private family = '"Source Sans 3", system-ui, sans-serif';
  private hovered: string | null = null;
  private selected: string | null = null;
  private cursor: string | null = null;
  private neighbours = new Set<string>();
  private dim = false;
  private moment = Infinity;
  private fresh = 0;
  private sizeScale = 1;
  private width = 0;
  private height = 0;
  /** Graph units per pixel at the framed distance: a mark's pixels to a cube's world size. */
  private unit = 1;
  /** Pages that came into view as the time control moved, by index, and when (ms): each pops in (`popScale`). */
  private pops = new Map<number, number>();
  private liftedZ: Float32Array = new Float32Array(0);
  private settledScale = 0;
  private anchorEl: HTMLElement | null = null;
  private anchorReserve = 0;
  private home = { target: [0, 0, 0] as [number, number, number], distance: 1000 };
  private flight: { target: THREE.Vector3; position: THREE.Vector3; vTarget: [number, number, number]; vPosition: [number, number, number]; done: () => void } | null = null;
  private still = false;
  private low = false;
  private press: { x: number; y: number } | null = null;
  private pointer: { x: number; y: number } | null = null;
  private pointerDirty = false;
  /** When the reader last took the camera, for turning again once idle. */
  private touched = -Infinity;
  private turning = true;
  private enterStart = -1;
  private last = 0;
  private frame = 0;
  private ready: Promise<void>;
  private killed = false;
  private observer: ResizeObserver | null = null;
  /** Colours already turned into the GPU's numbers: there are few distinct ones and many nodes. */
  private linear = new Map<string, [number, number, number]>();
  private screenRgb = new Map<string, [number, number, number]>();
  private receded = new Map<string, string>();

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
    const [three, { OrbitControls: Controls }, { RoundedBoxGeometry }, { RoomEnvironment }] = await Promise.all([
      import("three"),
      import("three/examples/jsm/controls/OrbitControls.js"),
      import("three/examples/jsm/geometries/RoundedBoxGeometry.js"),
      import("three/examples/jsm/environments/RoomEnvironment.js"),
    ]);
    // Killed while its modules loaded: make nothing (see canvas.ts).
    if (this.killed) return;
    const { container, look } = this.opts;
    this.three = three;
    this.family = bodyFamily(container);
    this.still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.low = isLowPower(navigator as Navigator & { deviceMemory?: number });
    // Transparent, so the stage's own ground (its radial gradient) is the background.
    const renderer = new three.WebGLRenderer({ antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.low ? 1.5 : 2));
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = three.NeutralToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.outputColorSpace = three.SRGBColorSpace;
    renderer.domElement.className = "lib-graph-orbit";
    this.renderer = renderer;
    this.camera = new three.PerspectiveCamera(FOV, 1, 1, 1e6);
    const world = new three.Scene();
    this.world = world;
    world.fog = new three.Fog(this.srgb(three, look.canvas), 1, 2);

    // A soft room for an environment, a warm key from the upper left and in front, a sky over a ground.
    const pmrem = new three.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    this.env = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    world.environment = this.env;
    this.keyLight = new three.DirectionalLight(this.srgb(three, mix(look.ink, look.accent, 0.92)), 2);
    world.add(this.keyLight, this.keyLight.target);
    world.add(new three.HemisphereLight(this.srgb(three, look.ink), this.srgb(three, look.canvas), 0.35));

    // Each form in the unit box: faceted ones have flat normals (non-indexed), the round ones are smooth.
    const faceted = (g: THREE.BufferGeometry) => {
      const flat = g.toNonIndexed();
      flat.computeVertexNormals();
      g.dispose();
      return flat;
    };
    const shapes = (detail: 0 | 1): THREE.BufferGeometry[] => [
      new RoundedBoxGeometry(1, 1, 1, detail ? 3 : 1, 0.18),
      faceted(new three.ConeGeometry(0.7, 1, 4, 1).rotateY(Math.PI / 4)),
      new three.CylinderGeometry(0.5, 0.5, 1, detail ? 32 : 14).rotateX(Math.PI / 2),
      new three.OctahedronGeometry(0.62, 0),
      new three.SphereGeometry(0.5, detail ? 28 : 12, detail ? 18 : 8),
    ];
    this.nearGeometry = shapes(1);
    this.farGeometry = shapes(0);
    this.haloTexture = this.makeHalo(three);

    const controls = new Controls(this.camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.09;
    controls.rotateSpeed = 0.55;
    controls.zoomSpeed = 0.8;
    controls.screenSpacePanning = true;
    // A small view turns a touch faster, and never takes the page's scroll for a zoom.
    controls.autoRotateSpeed = this.opts.compact ? AUTO_SPEED * 2 : AUTO_SPEED;
    if (this.opts.compact) {
      controls.enableZoom = false;
      controls.enablePan = false;
    }
    this.turning = !this.still;
    // The reader has it: it stops turning by itself, and a flight in progress lets go.
    controls.addEventListener("start", () => {
      this.turning = false;
      this.touched = performance.now();
      this.flight?.done();
      this.flight = null;
      this.wake();
    });
    controls.addEventListener("end", () => (this.touched = performance.now()));
    controls.addEventListener("change", this.wake);
    this.controls = controls;

    const canvas = rgba(look.canvas);
    const ink = rgba(look.ink);
    this.uniforms = {
      uView: { value: new three.Vector2(1, 1) },
      uFit: { value: 1000 },
      uFocal: { value: 1 },
      uCurve: { value: CURVATURE },
      uFog: { value: new three.Vector2(0, 1) },
      uSink: { value: FAR_SINK },
      uEnter: { value: this.still ? 1e3 : 0 },
      uPx: { value: renderer.getPixelRatio() },
      uCanvas: { value: new three.Vector4(canvas[0] / 255, canvas[1] / 255, canvas[2] / 255, 1) },
      uLight: { value: new three.Vector3(ink[0] / 255, ink[1] / 255, ink[2] / 255) },
    };
    this.anim = {
      uTime: { value: 0 },
      uBreath: { value: this.still ? 0 : 1 },
      uEnter: this.uniforms.uEnter!,
      uRim: { value: this.srgb(three, look.ink) },
      uRimK: { value: 0.45 },
      uEdge: { value: this.srgb(three, look.ai).multiplyScalar(0.9) },
      uRecede: { value: this.srgb(three, look.canvas) },
    };
    this.heroes = { selected: this.makeHero(three), hovered: this.makeHero(three) };
    for (const h of Object.values(this.heroes)) world.add(h.mesh, h.halo);

    // Under the cubes, the territories; over them, the light on the threads, then every name (as on the map).
    container.appendChild(this.regionLayer);
    container.appendChild(renderer.domElement);
    container.appendChild(this.flowLayer);
    container.appendChild(this.inkLayer);
    container.appendChild(this.labelLayer);
    const el = renderer.domElement;
    el.addEventListener("pointerdown", this.down);
    el.addEventListener("pointermove", this.move);
    el.addEventListener("pointerup", this.up);
    el.addEventListener("pointerleave", this.leave);
    document.addEventListener("visibilitychange", this.wake);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
    this.resize();
    this.wake();
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  /** The map's framing options are its own: the globes always open showing everything. */
  async setScene(scene: Scene, _opts: { fit?: boolean; ratio?: number; fitAll?: boolean } = {}): Promise<void> {
    await this.ready;
    const three = this.three;
    if (!three || !this.world) return;
    const first = !this.scene;
    this.scene = scene;
    this.nodes = scene.nodes;
    const lifted = lift(scene.nodes, scene.regions ?? []);
    this.z = lifted.z;
    this.regionZ = lifted.regionZ;
    this.index = new Map(scene.nodes.map((n, i) => [n.key, i]));
    const seen = new Set<string>();
    this.edges = scene.edges.filter((e) => {
      const pair = `${e.source}>${e.target}`;
      if (!this.index.has(e.source) || !this.index.has(e.target) || seen.has(pair)) return false;
      seen.add(pair);
      return true;
    });
    this.adjacent = new Map();
    const around: Array<Set<number>> = scene.nodes.map(() => new Set());
    for (const e of this.edges) {
      for (const [a, b] of [
        [e.source, e.target],
        [e.target, e.source],
      ] as const) {
        const set = this.adjacent.get(a) ?? new Set<string>();
        set.add(b);
        this.adjacent.set(a, set);
      }
      const a = this.index.get(e.source)!;
      const b = this.index.get(e.target)!;
      if (a !== b) {
        around[a]!.add(b);
        around[b]!.add(a);
      }
    }
    this.adjacency = around.map((s) => [...s]);
    this.seeds = Float32Array.from(scene.nodes, (n) => hash(n.key, 17));
    const keep = new Set(scene.labels.map((l) => l.key));
    for (const [key, el] of this.labelEls)
      if (!keep.has(key)) {
        el.remove();
        this.labelEls.delete(key);
        this.labelSizes.delete(key);
      }
    // Names are tried forced first, then by weight, as on the map.
    this.nameOrder = scene.nodes
      .map((_, i) => i)
      .filter((i) => !scene.nodes[i]!.dust && !scene.nodes[i]!.cluster)
      .sort((a, b) => {
        const x = scene.nodes[a]!;
        const y = scene.nodes[b]!;
        return Number(!!y.forceLabel) - Number(!!x.forceLabel) || Number(!!y.glow) - Number(!!x.glow) || y.size - x.size;
      });
    if (this.selected && !this.index.has(this.selected)) this.selected = null;
    if (this.hovered && !this.index.has(this.hovered)) this.hovered = null;
    this.liftedZ = this.z;
    this.home = fitView(this.nodes, this.z, this.width, this.height);
    this.unit = this.home.distance / Math.max(1, this.focal());
    this.settle();
    // The first scene arrives, space by space; after that (a filter, a cluster opened) it is simply there.
    if (first && !this.still) {
      this.arrival = entrancePlan(scene.nodes, scene.regions ?? [], this.home.distance * 0.1);
      this.enterStart = -1;
      this.uniforms.uEnter!.value = 0;
    } else this.arrival = { delay: new Float32Array(scene.nodes.length), height: new Float32Array(scene.nodes.length) };
    this.build(three);
    // The first scene is framed; after that the reader's own view stands.
    if (first) this.place(this.home.target, this.home.distance);
    this.light();
    this.wake();
  }

  /**
   * Gives every cube its room (`relax`), from the scene as it was laid out. Sizes are in pixels, so this waits for a view with
   * a size, and runs again when the marks' scale changes with the view's width.
   */
  private settle(): void {
    const scene = this.scene;
    if (!scene || !this.width) return;
    this.settledScale = this.sizeScale;
    const base = scene.nodes;
    this.nodes = base;
    this.z = this.liftedZ;
    const home = fitView(base, this.liftedZ, this.width, this.height);
    const unit = home.distance / Math.max(1, this.focal());
    const radius = Float32Array.from(base, (n) => {
      if (n.dust && base.length > BUSY_NODES) return 0;
      const side = SIDE * Math.max(n.size, n.glow ? 3.2 : 0) * this.sizeScale * unit * (n.cluster ? 0.75 : 1);
      const [kx, ky, kz] = proportionsOf(formOf(n));
      // A sphere that holds the cube with a gap round it: the room each mark keeps from the next.
      return side * Math.max(kx, ky, kz) * 0.62 + side * 0.14;
    });
    const placed = relax(base, this.liftedZ, scene.regions ?? [], this.regionZ, radius, base.length > CUBE_LIMIT ? 6 : 16);
    this.nodes = base.map((n, i) => ({ ...n, x: placed.x[i]!, y: placed.y[i]! }));
    this.z = placed.z;
    this.home = fitView(this.nodes, this.z, this.width, this.height);
    this.unit = this.home.distance / Math.max(1, this.focal());
  }

  /**
   * The element that follows the page held: its card, drawn at the cube itself. It is moved by the frame, never by React, so it
   * keeps to the cube through every turn and flight; `reserve` is how much of the view's right is covered (the page panel).
   */
  setAnchor(el: HTMLElement | null, reserve = 0): void {
    this.anchorEl = el;
    this.anchorReserve = reserve;
    this.placeAnchor();
    this.wake();
  }

  private placeAnchor(): void {
    const el = this.anchorEl;
    if (!el) return;
    const i = this.selected ? this.index.get(this.selected) : undefined;
    const d = i === undefined ? null : this.display(i);
    if (!d || !this.width) {
      el.style.visibility = "hidden";
      return;
    }
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const gap = 22;
    const edge = 12;
    const room = this.width - this.anchorReserve - edge;
    const r = Math.max(d.r, 8);
    let side = "right";
    let left = d.x + r + gap;
    if (left + w > room) {
      side = "left";
      left = d.x - r - gap - w;
    }
    left = Math.min(Math.max(left, edge), Math.max(edge, room - w));
    const top = Math.min(Math.max(d.y - 30, 12), Math.max(12, this.height - h - edge));
    const reach = side === "right" ? left - (d.x + r) : d.x - r - (left + w);
    el.style.visibility = "visible";
    el.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;
    if (el.dataset.side !== side) el.dataset.side = side;
    el.style.setProperty("--lib-anchor-y", `${Math.min(Math.max(d.y - top, 14), Math.max(14, h - 14)).toFixed(1)}px`);
    el.style.setProperty("--lib-anchor-reach", `${Math.max(0, reach).toFixed(1)}px`);
  }

  /** The page or cluster held lit; with `fly`, the camera comes to it and lands it clear of the card. */
  async select(key: string | null, opts: { fly?: boolean; ratio?: number; shiftX?: number; shiftY?: number } = {}): Promise<void> {
    await this.ready;
    const next = key && this.index.has(key) ? key : null;
    if (next !== this.selected) {
      this.selected = next;
      // The page held and its neighbours are fully modelled.
      this.retier();
    }
    this.light();
    const camera = this.camera;
    const controls = this.controls;
    if (!this.selected || !opts.fly || !camera || !controls || !this.three) return;
    this.turning = false;
    const i = this.index.get(this.selected)!;
    const n = this.nodes[i]!;
    const distance = Math.min(camera.position.distanceTo(controls.target), this.home.distance * 0.42);
    // The shift in pixels, as graph units at the new distance, along the camera's own right and up.
    const per = distance / this.focal();
    const right = new this.three.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new this.three.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const target = new this.three.Vector3(n.x, n.y, this.z[i]!).addScaledVector(right, (opts.shiftX ?? 0) * per).addScaledVector(up, -(opts.shiftY ?? 0) * per);
    await this.fly(target, distance);
  }

  async setCursor(key: string | null): Promise<void> {
    await this.ready;
    this.cursor = key;
    this.wake();
  }

  /** Draw the graph as it was at `at` (seconds); `fresh` marks what arrived in that last window. */
  async setMoment(at: number, fresh = 0): Promise<void> {
    await this.ready;
    this.moment = at;
    this.fresh = fresh;
    if (!this.scene) return;
    this.layout();
    this.light();
  }

  /** The pages a query matched, by key: lit, and the rest recedes as on the map. Null clears it. */
  async setQueryMatchKeys(keys: Iterable<string> | null): Promise<void> {
    await this.ready;
    this.queryKeys = keys ? new Set(keys) : null;
    this.light();
  }

  /** The same as a mask over the last scene's nodes in order. */
  async setQueryMatch(mask: Uint8Array | null): Promise<void> {
    await this.ready;
    this.queryKeys = mask ? new Set(this.nodes.flatMap((n, i) => (mask[i] ? [n.key] : []))) : null;
    this.light();
  }

  /** Pinned pages, by key: drawn at full strength whatever is focused. */
  async setPinKeys(keys: string[]): Promise<void> {
    await this.ready;
    this.pinKeys = new Set(keys);
    this.light();
  }

  /** The same as indexes into the last scene's nodes. */
  async setPins(nodes: number[]): Promise<void> {
    await this.ready;
    this.pinKeys = new Set(nodes.flatMap((i) => (this.nodes[i] ? [this.nodes[i]!.key] : [])));
    this.light();
  }

  /** Closer by `by` (less than 1 is further); 0 shows everything again. */
  async zoom(by: number): Promise<void> {
    await this.ready;
    const camera = this.camera;
    const controls = this.controls;
    if (!camera || !controls || !this.three) return;
    this.turning = false;
    this.touched = performance.now();
    if (by > 0) {
      const distance = Math.min(this.home.distance * 3, Math.max(this.home.distance * 0.03, camera.position.distanceTo(controls.target) / by));
      await this.fly(controls.target.clone(), distance);
    } else await this.fly(new this.three.Vector3(...this.home.target), this.home.distance);
  }

  kill(): void {
    this.killed = true;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.observer?.disconnect();
    document.removeEventListener("visibilitychange", this.wake);
    this.controls?.dispose();
    this.flight?.done();
    this.flight = null;
    this.drop();
    for (const h of Object.values(this.heroes ?? {})) {
      h.material.dispose();
      h.halo.material.dispose();
    }
    this.heroes = null;
    for (const g of [...this.nearGeometry, ...this.farGeometry]) g.dispose();
    this.haloTexture?.dispose();
    this.env?.dispose();
    this.keyLight?.dispose();
    this.world?.clear();
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer?.domElement.remove();
    for (const el of [this.labelLayer, this.regionLayer, this.inkLayer, this.flowLayer]) el.remove();
  }

  /** A colour three's lit materials take (linear), from the palette's sRGB. */
  private srgb(three: Three, colour: string): THREE.Color {
    const [r, g, b] = rgba(colour);
    return new three.Color().setRGB(r / 255, g / 255, b / 255, three.SRGBColorSpace);
  }

  /** A soft round glow, white in an alpha falloff, tinted by its sprite's colour. */
  private makeHalo(three: Three): THREE.DataTexture {
    const size = 64;
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const d = Math.min(1, Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2));
        const o = (y * size + x) * 4;
        data[o] = data[o + 1] = data[o + 2] = 255;
        data[o + 3] = Math.round(255 * (1 - d) ** 2.2);
      }
    const texture = new three.DataTexture(data, size, size);
    texture.needsUpdate = true;
    return texture;
  }

  /** Breathing, the arrival, the rim and the agent's edge, written into three's own shaders. */
  private patch(material: THREE.Material, own: Record<string, THREE.IUniform> = {}): void {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.anim, { uAgent: own.uAgent ?? { value: 0 } });
      shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${CUBE_VERTEX_HEAD}`).replace("#include <project_vertex>", CUBE_PROJECT);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${CUBE_FRAGMENT_HEAD}`)
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${CUBE_RIM}`)
        // Receded by the focus gradient after it is lit, so a page in the background sinks into the stage rather than catching the
        // light; weighted as the eye sees it, since this mix is in linear light.
        .replace("#include <tonemapping_fragment>", "gl_FragColor.rgb = mix(uRecede, gl_FragColor.rgb, pow(vLit, 2.2));\n#include <tonemapping_fragment>");
    };
  }

  /** The material of a fully modelled cube (clearcoat, a glossy object), or of a plainer one. */
  private cubeMaterial(three: Three, near: boolean): THREE.MeshStandardMaterial {
    const material =
      near && !this.low
        ? new three.MeshPhysicalMaterial({ roughness: 0.36, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.22, envMapIntensity: 0.55 })
        : new three.MeshStandardMaterial({ roughness: 0.45, metalness: 0, envMapIntensity: 0.55 });
    this.patch(material);
    return material;
  }

  private makeHero(three: Three): Hero {
    const agent = { value: 0 };
    const material = this.cubeMaterial(three, true);
    // Its own copy of the uniforms that differ from the instanced cubes': whether it is an agent's.
    this.patch(material, { uAgent: agent });
    material.emissiveIntensity = 0.35;
    const mesh = new three.Mesh(this.nearGeometry[0]!, material);
    mesh.visible = false;
    mesh.frustumCulled = false;
    const halo = new three.Sprite(new three.SpriteMaterial({ map: this.haloTexture, blending: three.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false, fog: false, opacity: 0 }));
    halo.visible = false;
    halo.renderOrder = 10;
    return { key: null, leaving: false, mesh, material, halo, agent, lift: [0, 0], tiltX: [0, 0], tiltY: [0, 0] };
  }

  private drop(): void {
    for (const object of [...this.nearMesh, ...this.farMesh, this.boardMesh, this.dustPoints, this.glowMesh, this.coreMesh, this.arrowMesh]) {
      if (!object) continue;
      this.world?.remove(object);
      // Each form's geometry was cloned for its mesh (its own per-cube attributes); the shared ones outlive a scene.
      object.geometry.dispose();
      (object.material as THREE.Material).dispose();
      if ("dispose" in object && typeof object.dispose === "function") object.dispose();
    }
    this.nearMesh = [];
    this.farMesh = [];
    this.boardMesh = this.dustPoints = this.glowMesh = this.coreMesh = this.arrowMesh = null;
  }

  /** The meshes for a new scene: the cubes in their tiers, and one instanced ribbon per thread (and glow, and arrow). */
  private build(three: Three): void {
    const world = this.world!;
    this.drop();
    const n = this.nodes.length;
    const plan = planTiers(this.nodes, { low: this.low, keep: this.kept() });
    this.tier = plan.tier;
    this.boards = plan.boards;
    this.form = Uint8Array.from(this.nodes, (node) => FORMS.indexOf(formOf(node)));
    const perForm = FORMS.map((_, f) => this.form.reduce((c, x) => c + (x === f ? 1 : 0), 0));
    const perInstance = (geometry: THREE.BufferGeometry, name: string, size: number, count: number) => {
      const a = new three.InstancedBufferAttribute(new Float32Array(Math.max(1, count) * size), size);
      a.setUsage(three.DynamicDrawUsage);
      geometry.setAttribute(name, a);
    };
    const cubes = (geometry: THREE.BufferGeometry, near: boolean, count: number) => {
      // Each tier's cubes carry their own phase and arrival (`aAnim`) on a copy of the shared shape's attributes.
      const g = geometry.clone();
      perInstance(g, "aAnim", 4, count);
      perInstance(g, "aLit", 1, count);
      const mesh = new three.InstancedMesh(g, this.cubeMaterial(three, near), Math.max(1, count));
      mesh.instanceMatrix.setUsage(three.DynamicDrawUsage);
      mesh.instanceColor = new three.InstancedBufferAttribute(new Float32Array(Math.max(1, count) * 3), 3);
      mesh.instanceColor.setUsage(three.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      world.add(mesh);
      return mesh;
    };
    if (plan.cap > 0) this.nearMesh = FORMS.map((_, f) => (perForm[f] ? cubes(this.nearGeometry[f]!, true, Math.min(plan.cap, perForm[f]!)) : null));
    if (!this.boards) this.farMesh = FORMS.map((_, f) => (perForm[f] ? cubes(this.farGeometry[f]!, false, perForm[f]!) : null));
    else {
      const g = new three.InstancedBufferGeometry();
      g.setAttribute("corner", new three.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      for (const [name, size] of [
        ["aPos", 3],
        ["aExtent", 2],
        ["aColor", 3],
        ["aAnim", 4],
      ] as const)
        perInstance(g, name, size, n);
      g.instanceCount = 0;
      this.boardMesh = new three.Mesh(
        g,
        new three.ShaderMaterial({
          vertexShader: BOARD_VERTEX,
          fragmentShader: BOARD_FRAGMENT,
          uniforms: this.uniforms,
          blending: three.CustomBlending,
          blendSrc: three.OneFactor,
          blendDst: three.OneMinusSrcAlphaFactor,
          blendSrcAlpha: three.OneFactor,
          blendDstAlpha: three.OneMinusSrcAlphaFactor,
        }),
      );
      this.boardMesh.frustumCulled = false;
      world.add(this.boardMesh);
    }
    if (n > BUSY_NODES) {
      const g = new three.BufferGeometry();
      g.setAttribute("position", new three.BufferAttribute(new Float32Array(n * 3), 3).setUsage(three.DynamicDrawUsage));
      g.setAttribute("aColor", new three.BufferAttribute(new Float32Array(n * 3), 3).setUsage(three.DynamicDrawUsage));
      g.setAttribute("aShow", new three.BufferAttribute(new Float32Array(n), 1).setUsage(three.DynamicDrawUsage));
      g.setDrawRange(0, 0);
      this.dustPoints = new three.Points(g, new three.ShaderMaterial({ vertexShader: DUST_VERTEX, fragmentShader: DUST_FRAGMENT, uniforms: this.uniforms }));
      this.dustPoints.frustumCulled = false;
      world.add(this.dustPoints);
    }

    // Threads: depth-tested against the cubes, never writing depth, drawn after them.
    const threadMaterial = (arrow = 0) =>
      new three.ShaderMaterial({
        vertexShader: EDGE_VERTEX,
        fragmentShader: EDGE_FRAGMENT,
        uniforms: { ...this.uniforms, uArrow: { value: arrow } },
        transparent: true,
        depthTest: true,
        depthWrite: false,
        // A ribbon's winding turns with its thread's direction on screen, so neither face is culled.
        side: three.DoubleSide,
        // sigma's blend: premultiplied colours over what is drawn, ONE, ONE_MINUS_SRC_ALPHA.
        blending: three.CustomBlending,
        blendSrc: three.OneFactor,
        blendDst: three.OneMinusSrcAlphaFactor,
        blendSrcAlpha: three.OneFactor,
        blendDstAlpha: three.OneMinusSrcAlphaFactor,
      });
    const instanced = (count: number, base: (g: THREE.InstancedBufferGeometry) => void) => {
      const g = new three.InstancedBufferGeometry();
      base(g);
      g.instanceCount = count;
      for (const [name, size] of [
        ["aFrom", 3],
        ["aTo", 3],
        ["aColor", 4],
        ["aWidth", 1],
        ["aTrim", 1],
      ] as const)
        perInstance(g, name, size, count);
      return g;
    };
    const m = this.edges.length;
    const strip = (g: THREE.InstancedBufferGeometry) => {
      const along: number[] = [];
      const index: number[] = [];
      for (let s = 0; s <= SEGMENTS; s++) along.push(s / SEGMENTS, -1, s / SEGMENTS, 1);
      for (let s = 0; s < SEGMENTS; s++) index.push(s * 2, s * 2 + 1, s * 2 + 2, s * 2 + 1, s * 2 + 3, s * 2 + 2);
      g.setAttribute("along", new three.BufferAttribute(new Float32Array(along), 2));
      g.setIndex(index);
    };
    const head = (g: THREE.InstancedBufferGeometry) => {
      g.setAttribute("along", new three.BufferAttribute(new Float32Array([1, 0, 1, -1, 1, 1]), 2));
      g.setIndex([0, 1, 2]);
    };
    // A busy scene draws its threads without a glow, as the map does.
    this.glowMesh = m > BUSY_EDGES ? null : new three.Mesh(instanced(m, strip), threadMaterial());
    this.coreMesh = new three.Mesh(instanced(m, strip), threadMaterial());
    this.arrowMesh = new three.Mesh(instanced(m, head), threadMaterial(1));
    let order = 1;
    for (const mesh of [this.glowMesh, this.coreMesh, this.arrowMesh]) {
      if (!mesh) continue;
      mesh.frustumCulled = false;
      mesh.renderOrder = order++;
      world.add(mesh);
      // A thread's ends never move: written once.
      const from = mesh.geometry.getAttribute("aFrom") as THREE.InstancedBufferAttribute;
      const to = mesh.geometry.getAttribute("aTo") as THREE.InstancedBufferAttribute;
      this.edges.forEach((e, k) => {
        const a = this.index.get(e.source)!;
        const b = this.index.get(e.target)!;
        from.setXYZ(k, this.nodes[a]!.x, this.nodes[a]!.y, this.z[a]!);
        to.setXYZ(k, this.nodes[b]!.x, this.nodes[b]!.y, this.z[b]!);
      });
      from.needsUpdate = true;
      to.needsUpdate = true;
    }
    for (const h of Object.values(this.heroes!)) {
      h.key = null;
      h.leaving = false;
      h.lift = [0, 0];
      h.mesh.visible = h.halo.visible = false;
    }
    this.assignSlots();
    this.layout();
  }

  /** What the near tier must hold whatever its cap: the page held, its neighbours. */
  private kept(): Set<string> {
    return new Set(this.selected ? [this.selected, ...(this.adjacent.get(this.selected) ?? [])] : []);
  }

  /** Each node's place in its tier's buffers. */
  private assignSlots(): void {
    const counts = [0, 0, 0];
    const forms = FORMS.map(() => [0, 0]);
    this.slot = new Int32Array(this.nodes.length);
    for (let i = 0; i < this.nodes.length; i++) {
      const tier = this.tier[i]!;
      // Cubes count within their form's mesh; the flat marks and the dust within their tier's.
      if (tier === TIER.dust || (tier === TIER.far && this.boards)) this.slot[i] = counts[tier]!++;
      else this.slot[i] = forms[this.form[i]!]![tier]!++;
    }
    FORMS.forEach((_, f) => {
      const near = this.nearMesh[f];
      const far = this.farMesh[f];
      if (near) near.count = forms[f]![TIER.near]!;
      if (far) far.count = forms[f]![TIER.far]!;
    });
    if (this.boardMesh) (this.boardMesh.geometry as THREE.InstancedBufferGeometry).instanceCount = counts[TIER.far]!;
    this.dustPoints?.geometry.setDrawRange(0, counts[TIER.dust]!);
  }

  /** The tiers again for a new page held: it and its neighbours come into the near tier. */
  private retier(): void {
    if (!this.scene || !this.three) return;
    const plan = planTiers(this.nodes, { low: this.low, keep: this.kept() });
    // Dust in or out of the near tier changes nothing the buffers cannot hold; anything else is a fresh build.
    this.tier = plan.tier;
    this.assignSlots();
    this.layout();
  }

  /** `canvas.ts`'s `reduceNode` sizes and the time control's hiding, for every node. */
  private reduceSizes(): Drawn[] {
    const before = this.drawn;
    const popping = !this.still && Number.isFinite(this.moment);
    const now = performance.now();
    return this.nodes.map((data, i) => {
      let size = data.size * this.sizeScale;
      if (data.glow) size = Math.max(size, 3.2 * this.sizeScale);
      // Just arrived in a replay: a touch larger for a moment.
      if (this.fresh && data.born && this.moment - data.born < this.fresh) size *= 1.5;
      const hidden = !!data.born && data.born > this.moment;
      // Came into view as the time control moved: it pops in rather than appearing. Going back takes it away at once.
      if (hidden) this.pops.delete(i);
      else if (popping && before[i]?.hidden && this.pops.size < POPPING) this.pops.set(i, now);
      return { size, hidden };
    });
  }

  /** A node's cube in the world: its middle, and its three edges. */
  private box(i: number): { x: number; y: number; z: number; sx: number; sy: number; sz: number } {
    const n = this.nodes[i]!;
    // A cluster is a place, not a page: a quarter smaller than its disc, so a folded graph is not a heap of blocks.
    const popped = this.pops.get(i);
    const pop = popped === undefined ? 1 : popScale((performance.now() - popped) / POP_MS);
    const side = SIDE * (this.drawn[i]?.size ?? n.size) * this.unit * (n.cluster ? 0.75 : 1) * pop;
    const [kx, ky, kz] = proportionsOf(formOf(n));
    return { x: n.x, y: n.y, z: this.z[i]!, sx: side * kx, sy: side * ky, sz: side * kz };
  }

  private heroHolds(key: string): boolean {
    const h = this.heroes;
    return !!h && ((h.selected.key === key && h.selected.mesh.visible) || (h.hovered.key === key && h.hovered.mesh.visible));
  }

  /** Writes one node's place, size, phase and arrival into its tier (none at all while hidden, or while its hero holds it). */
  private writeShape(i: number): void {
    const n = this.nodes[i]!;
    const s = this.slot[i]!;
    const off = !!this.drawn[i]?.hidden || this.heroHolds(n.key);
    const b = this.box(i);
    const agent = n.ai && (!n.aiAt || n.aiAt <= this.moment) ? 1 : 0;
    const anim = (attr: THREE.BufferAttribute) => attr.setXYZW(s, this.seeds[i]!, this.arrival.delay[i] ?? 0, this.arrival.height[i] ?? 0, agent);
    const tier = this.tier[i]!;
    if (tier === TIER.dust) {
      const g = this.dustPoints!.geometry;
      (g.getAttribute("position") as THREE.BufferAttribute).setXYZ(s, b.x, b.y, b.z);
      (g.getAttribute("aShow") as THREE.BufferAttribute).setX(s, off ? 0 : 1);
      return;
    }
    const mesh = (tier === TIER.near ? this.nearMesh : this.farMesh)[this.form[i]!];
    if (mesh) {
      const m = mesh.instanceMatrix.array as Float32Array;
      const o = s * 16;
      m.fill(0, o, o + 16);
      if (!off) {
        m[o] = b.sx;
        m[o + 5] = b.sy;
        m[o + 10] = b.sz;
        m[o + 12] = b.x;
        m[o + 13] = b.y;
        m[o + 14] = b.z;
        m[o + 15] = 1;
      }
      anim(mesh.geometry.getAttribute("aAnim") as THREE.BufferAttribute);
      return;
    }
    const g = this.boardMesh!.geometry;
    (g.getAttribute("aPos") as THREE.BufferAttribute).setXYZ(s, b.x, b.y, b.z);
    (g.getAttribute("aExtent") as THREE.BufferAttribute).setXY(s, off ? 0 : b.sx / 2, off ? 0 : b.sy / 2);
    anim(g.getAttribute("aAnim") as THREE.BufferAttribute);
  }

  private shapesChanged(): void {
    for (const mesh of [...this.nearMesh, ...this.farMesh]) {
      if (!mesh) continue;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.geometry.getAttribute("aAnim").needsUpdate = true;
    }
    if (this.boardMesh) for (const name of ["aPos", "aExtent", "aAnim"]) this.boardMesh.geometry.getAttribute(name).needsUpdate = true;
    if (this.dustPoints) for (const name of ["position", "aShow"]) this.dustPoints.geometry.getAttribute(name).needsUpdate = true;
  }

  /** Every node's place and size in its tier, written once per scene (and again when sizes change: a resize, the time control). */
  private layout(): void {
    this.drawn = this.reduceSizes();
    for (let i = 0; i < this.nodes.length; i++) this.writeShape(i);
    this.shapesChanged();
  }

  /** A node's own colour, as the map draws it: its space's, paled as dust, deeper when lately changed; a record the grey tag ground. */
  private baseColour(i: number): string {
    const { look } = this.opts;
    const data = this.nodes[i]!;
    // A record is the canon's grey tag ground (its product's mark drawn on it); held, the claret wash.
    if (data.mark) return data.key === this.selected ? look.accentSoft : look.record;
    let color = data.color;
    if (data.dust) color = mix(data.color, look.canvas, look.dust);
    if (data.glow) color = INKS.lately(look, data.color);
    if (this.fresh && data.born && this.moment - data.born < this.fresh) color = INKS.fresh(look, data.color);
    return color;
  }

  /** The same, receded by the focus gradient (`strengthColour`), for the marks that are not lit. */
  private colourOf(i: number): string {
    const held = this.nodes[i]!.mark && this.nodes[i]!.key === this.selected;
    return held ? this.baseColour(i) : this.recede(this.baseColour(i), i);
  }

  /** A lit cube's colour at a strength: its chroma going first, as `strengthColour` greys it; the fade into the stage is the shader's. */
  private toned(colour: string, s: number): string {
    // The focus and its neighbours keep their full colour (gradient.ts, strengthColour): only further recedes.
    if (s >= STRENGTH.one) return colour;
    const key = `tone|${colour}|${s}`;
    let out = this.receded.get(key);
    if (!out) {
      const keep = Math.min(1, Math.max(0, (s - STRENGTH.rest) / (STRENGTH.one - STRENGTH.rest)));
      this.receded.set(key, (out = mix(colour, fromOklch(oklch(colour).l, 0, 0), keep)));
    }
    return out;
  }

  private recede(colour: string, i: number): string {
    const s = this.strength[i] ?? 1;
    if (s >= STRENGTH.one) return colour;
    const key = `${colour}|${s}`;
    let out = this.receded.get(key);
    if (!out) this.receded.set(key, (out = strengthColour(colour, s, this.opts.look.canvas)));
    return out;
  }

  private linearOf(colour: string): [number, number, number] {
    let c = this.linear.get(colour);
    if (!c) {
      const v = this.srgb(this.three!, colour);
      c = [v.r, v.g, v.b];
      this.linear.set(colour, c);
    }
    return c;
  }

  private screenOf(colour: string): [number, number, number] {
    let c = this.screenRgb.get(colour);
    if (!c) {
      const [r, g, b] = rgba(colour);
      c = [r / 255, g / 255, b / 255];
      this.screenRgb.set(colour, c);
    }
    return c;
  }

  /** Every node's colour into its tier (on a new scene, focus, query, pins or moment; never on a camera move). */
  private paint(): void {
    for (let i = 0; i < this.nodes.length; i++) {
      const s = this.slot[i]!;
      const tier = this.tier[i]!;
      const mesh = tier === TIER.near ? this.nearMesh[this.form[i]!] : tier === TIER.far ? this.farMesh[this.form[i]!] : null;
      if (mesh) {
        const held = this.nodes[i]!.mark && this.nodes[i]!.key === this.selected;
        const strength = held ? 1 : (this.strength[i] ?? 1);
        const [r, g, b] = this.linearOf(this.toned(this.baseColour(i), strength));
        mesh.instanceColor!.setXYZ(s, r, g, b);
        (mesh.geometry.getAttribute("aLit") as THREE.BufferAttribute).setX(s, strength >= STRENGTH.one ? 1 : 0.1 + 0.9 * strength);
        continue;
      }
      const colour = this.colourOf(i);
      const [r, g, b] = this.screenOf(colour);
      const attr = (tier === TIER.dust ? this.dustPoints! : this.boardMesh!).geometry.getAttribute("aColor") as THREE.BufferAttribute;
      attr.setXYZ(s, r, g, b);
    }
    for (const mesh of [...this.nearMesh, ...this.farMesh])
      if (mesh) {
        mesh.instanceColor!.needsUpdate = true;
        mesh.geometry.getAttribute("aLit").needsUpdate = true;
      }
    if (this.boardMesh) this.boardMesh.geometry.getAttribute("aColor").needsUpdate = true;
    if (this.dustPoints) this.dustPoints.geometry.getAttribute("aColor").needsUpdate = true;
  }

  private focus(): string | null {
    return this.hovered ?? this.selected;
  }

  private get threadsOnFocus(): boolean {
    // Every link is drawn at rest (owner: a graph with no lines read as broken); only a scene too busy
    // to read as lines waits for a page to be pointed at.
    return (this.opts.threads ?? (this.opts.compact || this.edges.length <= BUSY_EDGES ? "always" : "focus")) === "focus";
  }

  /** Who is lit: the page pointed at or held, and its neighbours; the gradient over everything; the threads to draw. */
  private light(): void {
    // A renderer already let go (the view switched away) has nothing left to light.
    if (this.killed) return;
    const focus = this.focus();
    this.neighbours = new Set(focus ? [focus, ...(this.adjacent.get(focus) ?? [])] : []);
    this.dim = !!focus;
    this.labelLayer.dataset.dim = this.dim ? "true" : "false";
    const at = focus === null ? undefined : this.index.get(focus);
    const match = this.queryKeys ? Uint8Array.from(this.nodes, (n) => (this.queryKeys!.has(n.key) ? 1 : 0)) : null;
    const pins = [...this.pinKeys].flatMap((k) => (this.index.has(k) ? [this.index.get(k)!] : []));
    this.strength = nodeStrength({ count: this.nodes.length, adjacency: this.adjacency, focus: at ?? null, match, pins });
    this.chooseFlow();
    if (this.scene && this.three) {
      this.paint();
      this.paintThreads();
      this.cast();
    }
    this.wake();
  }

  /** Threads: `canvas.ts`'s `setScene` colours and `reduceEdge`: hidden at rest on the full screen, the focus's in its colours. */
  private paintThreads(): void {
    const { look } = this.opts;
    const focus = this.focus();
    const nodes = this.drawn;
    const write = (mesh: THREE.Mesh | null, glow: boolean) => {
      if (!mesh) return;
      const eg = mesh.geometry as THREE.InstancedBufferGeometry;
      const color = eg.getAttribute("aColor") as THREE.InstancedBufferAttribute;
      const width = eg.getAttribute("aWidth") as THREE.InstancedBufferAttribute;
      const trim = eg.getAttribute("aTrim") as THREE.InstancedBufferAttribute;
      const out = color.array as Float32Array;
      this.edges.forEach((e, k) => {
        const s = this.index.get(e.source)!;
        const t = this.index.get(e.target)!;
        const tint = e.color ?? look.edge;
        let c = glow ? INKS.shading(look, tint, e.typed) : INKS.thread(look, tint, e.typed);
        let w = glow ? e.size * (e.typed ? 5 : 4) : e.size;
        let hidden = (!!e.since && e.since > this.moment) || !!nodes[s]?.hidden || !!nodes[t]?.hidden;
        const own = (key: string | null) => key !== null && (e.source === key || e.target === key);
        if (!hidden && (this.dim || this.threadsOnFocus)) {
          if (!own(focus)) {
            if (this.threadsOnFocus) {
              // Hidden until a page is focused; a chosen page's kept as a faint trace while another is pointed at.
              hidden = glow || !own(this.selected);
              c = withAlpha(look.edge, 0.3);
            } else {
              // The rest falls back: plain threads go, typed ones stay as a faint trace.
              hidden = glow || !e.typed;
              c = withAlpha(look.edge, 0.14);
            }
          } else {
            const from = this.nodes[s]!.color;
            c = glow ? INKS.litShading(look, from, e.typed) : INKS.lit(look, from);
            w *= glow ? 1.15 : 1.35;
          }
        }
        if (hidden) out.fill(0, k * 4, k * 4 + 4);
        else gl(c, out, k * 4);
        width.setX(k, w);
        // An arrowed thread ends at its target's face.
        trim.setX(k, e.typed && !glow ? (SIDE * (nodes[t]?.size ?? 1) * this.unit) / 2 + this.unit * 2 : 0);
      });
      color.needsUpdate = true;
      width.needsUpdate = true;
      trim.needsUpdate = true;
    };
    write(this.glowMesh, true);
    write(this.coreMesh, false);
    write(this.arrowMesh, false);
  }

  /** Who the two heroes are: the page held, and the one pointed at (or the keyboard's next step). */
  private cast(): void {
    const heroes = this.heroes;
    if (!heroes) return;
    const pointed = this.hovered ?? this.cursor;
    this.assign(heroes.selected, this.selected);
    this.assign(heroes.hovered, pointed && pointed !== this.selected ? pointed : null);
  }

  private assign(hero: Hero, key: string | null): void {
    if (hero.key === key) {
      hero.leaving = false;
      return;
    }
    if (!key) {
      // It settles back before its page returns to its tier.
      hero.leaving = hero.key !== null;
      if (this.still) this.release(hero);
      return;
    }
    if (hero.key) this.release(hero);
    const i = this.index.get(key);
    if (i === undefined || this.drawn[i]?.hidden) return;
    const look = this.opts.look;
    hero.key = key;
    hero.leaving = false;
    hero.lift = [this.still ? 1 : 0, 0];
    hero.tiltX = [0, 0];
    hero.tiltY = [0, 0];
    const colour = this.colourOf(i);
    hero.material.color.copy(this.srgb(this.three!, colour));
    hero.material.emissive.copy(this.srgb(this.three!, colour));
    const n = this.nodes[i]!;
    hero.agent.value = n.ai && (!n.aiAt || n.aiAt <= this.moment) ? 1 : 0;
    // Claret's bloom for the selection alone; the page pointed at glows in its own colour.
    (hero.halo.material as THREE.SpriteMaterial).color.copy(this.srgb(this.three!, key === this.selected ? look.accent : colour));
    hero.mesh.geometry = this.nearGeometry[this.form[i]!]!;
    hero.mesh.visible = hero.halo.visible = true;
    this.writeShape(i);
    this.shapesChanged();
  }

  private release(hero: Hero): void {
    const key = hero.key;
    hero.key = null;
    hero.leaving = false;
    hero.mesh.visible = hero.halo.visible = false;
    const i = key === null ? undefined : this.index.get(key);
    if (i !== undefined) {
      this.writeShape(i);
      this.shapesChanged();
    }
  }

  /** One frame of each hero's springs and where it stands; true while any is still moving. */
  private stepHeroes(dt: number): boolean {
    const heroes = this.heroes;
    const three = this.three!;
    const camera = this.camera!;
    if (!heroes) return false;
    let moving = false;
    const pointed = this.hovered;
    for (const hero of Object.values(heroes)) {
      if (!hero.key || !hero.mesh.visible) continue;
      const i = this.index.get(hero.key)!;
      const b = this.box(i);
      const goal = hero.leaving ? 0 : 1;
      let tx = 0;
      let ty = 0;
      if (!this.still && hero.key === pointed && this.pointer && !hero.leaving) {
        const d = this.display(i);
        if (d) {
          const reach = Math.max(d.r * 3, 30);
          ty = Math.max(-1, Math.min(1, (this.pointer.x - d.x) / reach)) * TILT;
          tx = Math.max(-1, Math.min(1, (this.pointer.y - d.y) / reach)) * TILT;
        }
      }
      if (this.still) {
        hero.lift = [goal, 0];
        hero.tiltX = [0, 0];
        hero.tiltY = [0, 0];
      } else {
        hero.lift = springStep(hero.lift[0], hero.lift[1], goal, LIFT_OMEGA, dt);
        hero.tiltX = springStep(hero.tiltX[0], hero.tiltX[1], tx, TILT_OMEGA, dt);
        hero.tiltY = springStep(hero.tiltY[0], hero.tiltY[1], ty, TILT_OMEGA, dt);
        moving ||= Math.abs(hero.lift[0] - goal) > 1e-3 || Math.abs(hero.lift[1]) > 1e-3 || Math.abs(hero.tiltX[0] - tx) > 1e-3 || Math.abs(hero.tiltY[0] - ty) > 1e-3;
      }
      if (hero.leaving && hero.lift[0] < 0.01) {
        this.release(hero);
        continue;
      }
      const k = Math.max(0, hero.lift[0]);
      hero.mesh.position.set(b.x, b.y + 0.6 * b.sy * k, b.z);
      hero.mesh.scale.set(b.sx, b.sy, b.sz).multiplyScalar(1 + 0.15 * k);
      // Tilted toward the pointer about the camera's own up and right.
      const up = new three.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
      const right = new three.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      hero.mesh.quaternion.setFromAxisAngle(up, hero.tiltY[0]).multiply(new three.Quaternion().setFromAxisAngle(right, hero.tiltX[0]));
      hero.material.emissiveIntensity = 0.35 * k;
      hero.halo.position.copy(hero.mesh.position);
      const glow = Math.max(b.sx, b.sy) * 4.2;
      hero.halo.scale.set(glow, glow, 1);
      (hero.halo.material as THREE.SpriteMaterial).opacity = 0.55 * k;
    }
    return moving;
  }

  private focal(): number {
    return this.height / 2 / Math.tan((FOV * Math.PI) / 360);
  }

  /** Aims the camera at `target` from `distance`, keeping the angle it looks from (the opening angle, the first time). */
  private place(target: [number, number, number], distance: number): void {
    const camera = this.camera!;
    const controls = this.controls!;
    const dir = camera.position.clone().sub(controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0.42, -0.62, 1);
    dir.normalize();
    controls.target.set(...target);
    camera.position.copy(controls.target).addScaledVector(dir, distance);
    controls.update();
  }

  /** The camera to `target` from `distance` on a critically damped spring; at once under reduced motion. */
  private fly(target: THREE.Vector3, distance: number): Promise<void> {
    const camera = this.camera!;
    const controls = this.controls!;
    const dir = camera.position.clone().sub(controls.target).normalize();
    const to = target.clone().addScaledVector(dir, distance);
    if (this.still) {
      controls.target.copy(target);
      camera.position.copy(to);
      controls.update();
      this.wake();
      return Promise.resolve();
    }
    return new Promise((done) => {
      this.flight?.done();
      this.flight = { target: target.clone(), position: to, vTarget: [0, 0, 0], vPosition: [0, 0, 0], done };
      this.wake();
    });
  }

  private stepFlight(dt: number): void {
    const f = this.flight;
    if (!f) return;
    const camera = this.camera!;
    const controls = this.controls!;
    const scale = Math.max(1, f.position.distanceTo(f.target));
    let settled = true;
    for (const [now, goal, v] of [
      [controls.target, f.target, f.vTarget],
      [camera.position, f.position, f.vPosition],
    ] as const) {
      for (const [k, axis] of (["x", "y", "z"] as const).entries()) {
        const [x, nv] = springStep(now[axis], v[k]!, goal[axis], FLY_OMEGA, dt);
        now[axis] = x;
        v[k] = nv;
        if (Math.abs(x - goal[axis]) > scale * 2e-4 || Math.abs(nv) > scale * 2e-3) settled = false;
      }
    }
    if (settled) {
      controls.target.copy(f.target);
      camera.position.copy(f.position);
      this.flight = null;
      f.done();
    }
  }

  private resize(): void {
    const renderer = this.renderer;
    const camera = this.camera;
    if (!renderer || !camera) return;
    const { clientWidth: w, clientHeight: h } = this.opts.container;
    if (!w || !h) return;
    const unsized = !this.width;
    this.width = w;
    this.height = h;
    renderer.setSize(w, h, true);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    (this.uniforms.uView!.value as THREE.Vector2).set(w, h);
    this.uniforms.uFocal!.value = this.focal();
    // Marks are sized in pixels: on a narrow view they shrink a little, as on the map.
    this.sizeScale = Math.min(1, Math.max(0.55, Math.sqrt(w / 1100)));
    if (this.scene) {
      if (unsized || this.settledScale !== this.sizeScale) {
        this.settle();
        // The threads end at the cubes: draw them again where the cubes now are.
        if (this.three) this.build(this.three);
      }
      this.home = fitView(this.nodes, this.z, w, h);
      this.unit = this.home.distance / Math.max(1, this.focal());
      // The first scene came before the view had a size: frame it now.
      if (unsized) this.place(this.home.target, this.home.distance);
      this.layout();
      this.paintThreads();
    }
    this.wake();
  }

  /** A frame is wanted: one is asked for, unless one is coming. */
  private wake = (): void => {
    if (!this.frame && !this.killed && this.renderer) this.frame = requestAnimationFrame(this.tick);
  };

  private tick = (now: number): void => {
    this.frame = 0;
    if (this.killed) return;
    const renderer = this.renderer;
    const camera = this.camera;
    const controls = this.controls;
    // Hidden: nothing drawn until it is shown again (`visibilitychange` wakes it).
    if (!renderer || !camera || !controls || !this.scene || !this.width || document.hidden) return;
    const dt = Math.min(1 / 20, Math.max(0, (now - (this.last || now)) / 1000));
    this.last = now;
    let moving = false;
    if (this.pointerDirty && this.pointer) {
      this.pointerDirty = false;
      this.hover(this.pick(this.pointer.x, this.pointer.y));
    }
    if (this.flight) {
      this.stepFlight(dt);
      moving = true;
    }
    // It turns by itself once the reader has been idle, and holds still while a page is pointed at or held.
    if (!this.still && !this.turning && now - this.touched > IDLE_MS && !this.flight) this.turning = true;
    controls.autoRotate = this.turning && !this.hovered && !this.selected;
    moving = controls.update(dt) || controls.autoRotate || moving;
    if (!this.still) {
      this.anim.uTime!.value = now / 1000;
      if (this.enterStart < 0) this.enterStart = now;
      const enter = (now - this.enterStart) / 1000;
      this.uniforms.uEnter!.value = enter;
      // Breathing never settles while motion is allowed.
      moving = true;
    }
    moving = this.stepPops(now) || moving;
    moving = this.stepHeroes(dt) || moving;
    this.render(now);
    if (moving || this.pointerDirty || (this.flowEdges.length && !this.still)) this.wake();
  };

  /** The pages popping in grow a step; true while any still does. */
  private stepPops(now: number): boolean {
    if (!this.pops.size) return false;
    const stamp = performance.now();
    for (const [i, start] of [...this.pops]) {
      this.writeShape(i);
      if (stamp - start >= POP_MS) this.pops.delete(i);
    }
    this.shapesChanged();
    return true;
  }

  /** A ring from each page popping in, widening and fading as it settles, in the page's own colour. */
  private pulses(ctx: CanvasRenderingContext2D): void {
    const stamp = performance.now();
    for (const [i, start] of this.pops) {
      const t = (stamp - start) / POP_MS;
      const d = t < 1 ? this.display(i) : null;
      if (!d) continue;
      const k = 1 - (1 - t) ** 3;
      ctx.beginPath();
      ctx.arc(d.x, d.y, Math.max(d.r, 4) * (1.1 + 1.9 * k), 0, Math.PI * 2);
      ctx.lineWidth = 2 * (1 - k) + 0.5;
      ctx.strokeStyle = withAlpha(this.baseColour(i), 0.55 * (1 - k));
      ctx.stroke();
    }
  }

  /** One frame: the cubes and threads on the GPU, then the map's 2D layers over and under them. */
  private render(now: number): void {
    const renderer = this.renderer;
    const camera = this.camera;
    const controls = this.controls;
    if (!renderer || !camera || !controls || !this.scene || !this.width) return;
    const distance = camera.position.distanceTo(controls.target);
    this.uniforms.uFit!.value = this.home.distance;
    // Depth is precise only over what is near: the planes follow the camera.
    camera.near = Math.max(0.5, distance * 0.02);
    camera.far = distance + this.home.distance * 4;
    camera.updateProjectionMatrix();
    // What is far sinks into the stage, from the near side of the graph to its far side.
    const near = distance - this.home.distance * 0.45;
    const far = distance + this.home.distance * 0.55;
    (this.uniforms.uFog!.value as THREE.Vector2).set(near, far);
    const fog = this.world!.fog as THREE.Fog;
    fog.near = Math.max(0, near);
    fog.far = far + this.home.distance * 0.6;
    // The key light stands up and to the left of the eye, a little in front, wherever it has turned.
    const key = this.keyLight!;
    const right = new this.three!.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new this.three!.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const back = camera.position.clone().sub(controls.target).normalize();
    key.position.copy(controls.target).addScaledVector(right, -0.55 * distance).addScaledVector(up, 0.7 * distance).addScaledVector(back, 0.6 * distance);
    key.target.position.copy(controls.target);
    key.target.updateMatrixWorld();
    renderer.render(this.world!, camera);
    this.drawRegions();
    this.placeNames();
    this.placeAnchor();
    this.flow(now);
  }

  /** A graph point in the view's pixels (y down, as the 2D layers draw), its depth, and the pixels a graph unit spans there. */
  private project(x: number, y: number, z: number): { x: number; y: number; depth: number; perUnit: number } | null {
    const camera = this.camera!;
    const v = new this.three!.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse);
    const depth = -v.z;
    if (depth <= 1e-3) return null;
    v.applyMatrix4(camera.projectionMatrix);
    return { x: (v.x * 0.5 + 0.5) * this.width, y: (0.5 - v.y * 0.5) * this.height, depth, perUnit: this.focal() / depth };
  }

  /** A node where it is drawn: its middle and the radius of its cube's face in pixels. */
  private display(i: number): { x: number; y: number; r: number } | null {
    const d = this.drawn[i];
    if (!d || d.hidden) return null;
    const b = this.box(i);
    const p = this.project(b.x, b.y, b.z);
    if (!p) return null;
    return { x: p.x, y: p.y, r: (Math.max(b.sx, b.sy) / 2) * p.perUnit };
  }

  private sized(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
    const { width, height } = this;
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

  /** Each region as its globe's silhouette, in the map's fill and edge at 60% (the cubes carry the depth), the farthest first. */
  private drawRegions(): void {
    const ctx = this.sized(this.regionLayer);
    if (!ctx || !this.scene) return;
    const { width, height } = this;
    ctx.clearRect(0, 0, width, height);
    const { look } = this.opts;
    const fade = (this.dim ? 0.4 : 1) * 0.6;
    const placed = (this.scene.regions ?? []).flatMap((region) => {
      const c = this.project(region.x, region.y, this.regionZ.get(regionKey(region)) ?? 0);
      return c ? [{ region, c }] : [];
    });
    placed.sort((a, b) => b.c.depth - a.c.depth);
    for (const { region, c } of placed) {
      const r = region.r * c.perUnit;
      if (r < 6 || c.x + r < 0 || c.x - r > width || c.y + r < 0 || c.y - r > height) continue;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      if (region.filled) {
        const glow = ctx.createRadialGradient(c.x, c.y, r * 0.2, c.x, c.y, r);
        glow.addColorStop(0, withAlpha(region.color, look.territory.middle * fade));
        glow.addColorStop(1, withAlpha(region.color, look.territory.edge * fade));
        ctx.fillStyle = glow;
        ctx.fill();
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = withAlpha(region.color, (region.filled ? look.territory.line : look.territory.branch) * fade);
      ctx.stroke();
    }
  }

  /** The threads a light travels along: the lit page's (none at rest on the full screen), never one not yet written. */
  private chooseFlow(): void {
    if (this.still) return;
    const focus = this.focus();
    if (this.threadsOnFocus && !focus) {
      this.flowEdges = [];
      return;
    }
    const out: OrbitCanvas["flowEdges"] = [];
    this.edges.forEach((e, edge) => {
      if (e.since && e.since > this.moment) return;
      if (focus && e.source !== focus && e.target !== focus) return;
      const seed = [...e.key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
      // Each light in its thread's own colour, made from the page that wrote the link.
      const tint = this.nodes[this.index.get(e.source)!]!.color;
      out.push({ edge, color: INKS.light(this.opts.look, tint), phase: (seed % 1000) / 1000, speed: 0.12 + ((seed >> 10) % 100) / 1000 });
    });
    out.sort((x, y) => this.edges[y.edge]!.size - this.edges[x.edge]!.size);
    this.flowEdges = out.slice(0, focus ? FLOWING / 2 : FLOWING);
  }

  /** One frame of the light along the threads (`canvas.ts`'s `flow`). */
  private flow(time: number): void {
    const ctx = this.sized(this.flowLayer);
    if (!ctx) return;
    const { width, height } = this;
    ctx.clearRect(0, 0, width, height);
    if (this.still || this.flight) return;
    const focus = this.focus();
    for (const f of this.flowEdges) {
      const e = this.edges[f.edge]!;
      const s = this.index.get(e.source)!;
      const t = this.index.get(e.target)!;
      if (this.drawn[s]?.hidden || this.drawn[t]?.hidden) continue;
      const a = this.project(this.nodes[s]!.x, this.nodes[s]!.y, this.z[s]!);
      const b = this.project(this.nodes[t]!.x, this.nodes[t]!.y, this.z[t]!);
      if (!a || !b) continue;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 18) continue;
      // The same pace on every thread, in pixels, so a long link is not a fast one.
      const k = ((time / 1000) * (f.speed * 260) / length + f.phase) % 1;
      const p = curvePoint(a, b, e.curvature ?? CURVATURE, k);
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

  /** Every name, in the map's order and the map's hand (`canvas.ts`'s `placeNames`), none on another. */
  private placeNames(): void {
    const ctx = this.sized(this.inkLayer);
    if (!ctx) return;
    const { look } = this.opts;
    const { width, height } = this;
    ctx.clearRect(0, 0, width, height);
    this.pulses(ctx);
    // What floats over the view (its buttons, key, card, time strip) is taken before any name is placed.
    const taken: Box[] = reservedBoxes(this.opts.container);
    const inside = (b: Box) => b[0] >= 4 && b[1] >= 4 && b[2] <= width - 4 && b[3] <= height - 4;
    const free = (b: Box) => inside(b) && !taken.some((t) => overlaps(b, t));
    const size = 14;
    const short = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST - 1).trimEnd()}…` : text);

    // A page's name beside it: to its right, or its left; the page in hand may also go above or below it.
    const pageName = (i: number, strong: boolean): boolean => {
      const n = this.nodes[i]!;
      const d = this.display(i);
      if (!d || !n.label) return false;
      const text = short(n.label);
      const hub = (n.degree ?? 0) >= HUB_DEGREE;
      const px = strong ? size + 3 : hub ? size + 1 : size;
      ctx.font = `${strong ? 700 : hub ? 600 : 500} ${px}px ${this.family}`;
      const w = ctx.measureText(text).width;
      const pad = strong ? 6 : 2;
      const h = px + (strong ? 10 : 4);
      const across = w + pad * 2;
      const centred = Math.min(Math.max(d.x - across / 2, 4), width - 4 - across);
      const spots: Box[] = [
        [d.x + d.r + 5, d.y - h / 2, d.x + d.r + 5 + across, d.y + h / 2],
        [d.x - d.r - 5 - across, d.y - h / 2, d.x - d.r - 5, d.y + h / 2],
        ...(strong
          ? ([
              [centred, d.y - d.r - 6 - h, centred + across, d.y - d.r - 6],
              [centred, d.y + d.r + 6, centred + across, d.y + d.r + 6 + h],
            ] as Box[])
          : []),
      ];
      for (const box of spots) {
        if (!free(box) && !(strong && inside(box))) continue;
        const mid = (box[1] + box[3]) / 2;
        taken.push(box);
        // The map's hand: light ink over a halo of the stage, heavier on the name in focus.
        ctx.lineJoin = "round";
        ctx.lineWidth = strong ? 6 : 4;
        ctx.strokeStyle = look.halo;
        ctx.strokeText(text, box[0] + pad, mid + px / 3);
        ctx.fillStyle = strong ? look.ink : withAlpha(look.ink, hub ? 0.96 : 0.88);
        ctx.fillText(text, box[0] + pad, mid + px / 3);
        return true;
      }
      return false;
    };

    // 0. A record's mark on its cube, once it can hold two letters at the canon's 11px floor (as on the map).
    ctx.textAlign = "center";
    this.nodes.forEach((n, i) => {
      if (!n.mark) return;
      const d = this.display(i);
      if (!d || d.r < 9 || d.x < -d.r || d.y < -d.r || d.x > width + d.r || d.y > height + d.r) return;
      const px = Math.min(13, Math.max(11, Math.round(d.r)));
      ctx.font = `700 ${px}px ${this.family}`;
      ctx.fillStyle = this.dim && !this.neighbours.has(n.key) ? look.muted : look.ink;
      ctx.fillText(n.mark, d.x, d.y + px / 3);
    });
    ctx.textAlign = "start";

    // 1. The page pointed at, focused or chosen by the keyboard: its name always.
    const essential = [this.hovered, this.selected, this.cursor].filter((k, i, all): k is string => !!k && all.indexOf(k) === i && this.index.has(k));
    for (const k of essential) pageName(this.index.get(k)!, true);

    // 2. Places.
    this.placePlaces(taken, inside);

    // 3. Pages by weight; while one is lit, its neighbours first and nothing else.
    const budget = 32;
    let placed = 0;
    const order = this.dim ? [...this.neighbours].map((k) => this.index.get(k)!).sort((a, b) => this.nodes[b]!.size - this.nodes[a]!.size) : this.nameOrder;
    for (let k = 0; k < order.length && placed < budget && k < 900; k++) {
      const i = order[k]!;
      if (essential.includes(this.nodes[i]!.key)) continue;
      const d = this.display(i);
      // A small cube earns its name only once the reader has come close to it, unless it is forced.
      if (!d || (!this.dim && !this.nodes[i]!.forceLabel && d.r < 6)) continue;
      if (pageName(i, false)) placed++;
    }

    // 4. Typed links' names, at their middles, while their page is lit.
    const focus = this.focus();
    if (this.dim && focus) {
      ctx.font = `600 12px ${this.family}`;
      for (const e of this.edges) {
        if (!e.typed || !e.label || (e.source !== focus && e.target !== focus)) continue;
        const s = this.index.get(e.source)!;
        const t = this.index.get(e.target)!;
        if (this.drawn[s]?.hidden || this.drawn[t]?.hidden) continue;
        const ps = this.project(this.nodes[s]!.x, this.nodes[s]!.y, this.z[s]!);
        const pt = this.project(this.nodes[t]!.x, this.nodes[t]!.y, this.z[t]!);
        // A short thread's name would sit on its pages: the card names it instead.
        if (!ps || !pt || Math.hypot(pt.x - ps.x, pt.y - ps.y) < 90) continue;
        const m = curvePoint(ps, pt, e.curvature ?? CURVATURE, 0.5);
        const text = short(e.label);
        const w = ctx.measureText(text).width;
        const box: Box = [m.x - w / 2 - 5, m.y - 9, m.x + w / 2 + 5, m.y + 9];
        if (!free(box)) continue;
        taken.push(box);
        roundRect(ctx, box[0], box[1], box[2] - box[0], 18, 9);
        ctx.fillStyle = look.halo;
        ctx.fill();
        ctx.fillStyle = look.muted;
        ctx.fillText(text, box[0] + 5, m.y + 4);
      }
    }
  }

  /** The region a place's label names: the one on whose rim `scene.ts` put it. */
  private regionOf(l: SceneLabel): SceneRegion | undefined {
    return (this.scene!.regions ?? []).find((r) => Math.abs(r.x - l.x) < 1e-3 && Math.abs(r.y + r.r - l.y) < 1e-3 && (l.radius === undefined || Math.abs(r.r - l.radius) < 1e-3));
  }

  /** The HTML names of places, each over the top of its globe, placed against what is already taken (`canvas.ts`'s `placePlaces`). */
  private placePlaces(taken: Box[], inside: (b: Box) => boolean): void {
    const at = (l: SceneLabel) => {
      const region = this.regionOf(l);
      if (!region) {
        const p = this.project(l.x, l.y, 0);
        return p ? { x: p.x, y: p.y, r: Infinity } : null;
      }
      const c = this.project(region.x, region.y, this.regionZ.get(regionKey(region)) ?? 0);
      return c ? { x: c.x, y: c.y - region.r * c.perUnit, r: region.r * c.perUnit } : null;
    };
    const order = [...this.scene!.labels].sort((a, b) => a.tier - b.tier || (b.count ?? 0) - (a.count ?? 0));
    const where = new Map(order.map((l) => [l.key, at(l)]));
    // Spaces always; a branch once its globe is big enough on screen to be a place of its own.
    const wanted = order.filter((l) => {
      const w = where.get(l.key);
      return w && (l.tier === 0 || l.radius === undefined || w.r >= (l.tier === 1 ? 40 : 70));
    });
    // Reading a size after writing a position forces a layout per label: read new ones' sizes together.
    const fresh: Array<[string, HTMLDivElement]> = [];
    for (const l of wanted) {
      if (this.labelEls.has(l.key)) continue;
      const el = document.createElement("div");
      el.className = "lib-graph-label";
      el.dataset.tier = String(l.tier);
      // A place wears its space's colour, so a name and the globe it names read as one (graph.css).
      const hue = this.regionOf(l)?.color;
      if (hue) el.style.setProperty("--lib-label-hue", hue);
      el.textContent = l.text.length > LONGEST ? `${l.text.slice(0, LONGEST - 1).trimEnd()}…` : l.text;
      if (l.count !== undefined) {
        const c = document.createElement("span");
        c.textContent = l.count.toLocaleString("en-GB");
        el.appendChild(c);
      }
      this.labelLayer.appendChild(el);
      this.labelEls.set(l.key, el);
      fresh.push([l.key, el]);
    }
    for (const [key, el] of fresh) this.labelSizes.set(key, [el.offsetWidth, el.offsetHeight]);
    const shown = new Set<string>();
    for (const l of wanted) {
      if (this.dim && l.tier > 0) continue;
      const el = this.labelEls.get(l.key)!;
      const [w, h] = this.labelSizes.get(l.key) ?? [l.text.length * 8, 18];
      const p = where.get(l.key)!;
      const top = p.y - h / 2;
      const box: Box = [p.x - w / 2 - 4, top - 2, p.x + w / 2 + 4, top + h + 2];
      if (!inside(box) || taken.some((t) => overlaps(box, t))) continue;
      taken.push(box);
      shown.add(l.key);
      el.style.transform = `translate(${Math.round(p.x - w / 2)}px, ${Math.round(top)}px)`;
    }
    for (const [key, el] of this.labelEls) {
      const on = shown.has(key) ? "true" : "false";
      if (el.dataset.shown !== on) el.dataset.shown = on;
    }
  }

  /** The node under a point: of those whose cube (and a little) holds it, the lit before the receded, then the nearest. */
  private pick(x: number, y: number): string | null {
    const camera = this.camera!;
    let best: string | null = null;
    let bestRank = Infinity;
    this.nodes.forEach((n, i) => {
      const d = this.display(i);
      if (!d || (d.x - x) ** 2 + (d.y - y) ** 2 > (d.r + 3) ** 2) return;
      const depth = Math.hypot(n.x - camera.position.x, n.y - camera.position.y, this.z[i]! - camera.position.z);
      const rank = ((this.strength[i] ?? 1) < 0.4 ? 1e12 : 0) + depth;
      if (rank < bestRank) {
        bestRank = rank;
        best = n.key;
      }
    });
    return best;
  }

  private hover(key: string | null): void {
    if (key === this.hovered) return;
    this.hovered = key;
    if (this.renderer) this.renderer.domElement.style.cursor = key ? "pointer" : "";
    this.light();
    this.opts.onHover?.(key);
  }

  private point(e: PointerEvent): { x: number; y: number } {
    const box = this.renderer!.domElement.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  private down = (e: PointerEvent): void => {
    this.press = e.button === 0 ? this.point(e) : null;
  };

  /** Pointing is read once a frame, however often the pointer moves. */
  private move = (e: PointerEvent): void => {
    if (e.buttons) return;
    this.pointer = this.point(e);
    this.pointerDirty = true;
    this.wake();
  };

  private up = (e: PointerEvent): void => {
    const press = this.press;
    this.press = null;
    if (!press) return;
    const p = this.point(e);
    // A drag turns the graph; only a press that stayed put is a click.
    if (Math.hypot(p.x - press.x, p.y - press.y) > 4) return;
    const key = this.pick(p.x, p.y);
    if (key) this.opts.onClick?.(key);
    else this.opts.onStageClick?.();
  };

  private leave = (): void => {
    this.pointer = null;
    this.pointerDirty = false;
    this.hover(null);
  };
}
