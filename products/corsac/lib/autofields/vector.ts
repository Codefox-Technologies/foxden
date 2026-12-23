/**
 * Only outlined squares count as boxes: a filled one is a bullet or a rule cap. Telling a blank from a divider
 * needs the text around it, so heuristics.ts does that. Same space as text.ts: the rotated pdfjs viewport at
 * scale 1, top-left origin.
 */

export interface VecRect {
  left: number;
  top: number;
  w: number;
  h: number;
}

interface PageVectors {
  rules: VecRect[];
  /** Nothing is ever placed on one: a horizontal rule crossed by one is a table gridline, not a blank. */
  verticals: VecRect[];
  boxes: VecRect[];
}

/** Thicker than this across its short side is a filled block, not a rule. */
const RULE_MAX_THICKNESS = 3;
/** Shorter than this is a bullet, a tick, or a gridline stub. */
const RULE_MIN_LENGTH = 40;
const RULE_MIN_ASPECT = 8;

const BOX_MIN = 5;
const BOX_MAX = 30;
const BOX_MIN_ASPECT = 0.6;
const BOX_MAX_ASPECT = 1.7;

interface OperatorList {
  fnArray: number[] | Int32Array;
  argsArray: unknown[];
}
interface PageProxy {
  getOperatorList(): Promise<OperatorList>;
}
interface Ops {
  save: number;
  restore: number;
  transform: number;
  constructPath: number;
  stroke: number;
  closeStroke: number;
  fill: number;
  eoFill: number;
  fillStroke: number;
  eoFillStroke: number;
  closeFillStroke: number;
  closeEOFillStroke: number;
}

/** PDF order, `m = a × b`. pdfjs's `Util.transform` is not documented API. */
export function mul(a: number[], b: number[]): number[] {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/** All four corners: under a rotated or mirrored CTM two opposite corners do not bound the shape. */
function boundsUnder(m: number[], mm: number[]): VecRect {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [
    [mm[0], mm[1]],
    [mm[2], mm[1]],
    [mm[2], mm[3]],
    [mm[0], mm[3]],
  ]) {
    xs.push(m[0] * x + m[2] * y + m[4]);
    ys.push(m[1] * x + m[3] * y + m[5]);
  }
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, w: Math.max(...xs) - left, h: Math.max(...ys) - top };
}

function isRule(r: VecRect): boolean {
  return r.h <= RULE_MAX_THICKNESS && r.w >= RULE_MIN_LENGTH && r.w >= r.h * RULE_MIN_ASPECT;
}

function isVerticalRule(r: VecRect): boolean {
  return r.w <= RULE_MAX_THICKNESS && r.h >= RULE_MIN_LENGTH && r.h >= r.w * RULE_MIN_ASPECT;
}

function isBox(r: VecRect): boolean {
  if (!(r.h > 0) || !(r.w > 0)) return false;
  const within = (v: number) => v >= BOX_MIN && v <= BOX_MAX;
  if (!within(r.w) || !within(r.h)) return false;
  const aspect = r.w / r.h;
  return aspect >= BOX_MIN_ASPECT && aspect <= BOX_MAX_ASPECT;
}

/**
 * `constructPath`'s arguments are `[paintOp, pathData, minMax]`; only the paint op and the bounding box
 * matter. Paths that end in a clip (`endPath`) are page furniture and in neither paint set.
 */
export async function extractPageVectors(
  ops: Ops,
  page: PageProxy,
  viewportTransform: number[],
): Promise<PageVectors> {
  const outlined = new Set([
    ops.stroke,
    ops.closeStroke,
    ops.fillStroke,
    ops.eoFillStroke,
    ops.closeFillStroke,
    ops.closeEOFillStroke,
  ]);
  const painted = new Set([...outlined, ops.fill, ops.eoFill]);

  const list = await page.getOperatorList();
  const rules: VecRect[] = [];
  const verticals: VecRect[] = [];
  const boxes: VecRect[] = [];
  const stack: number[][] = [];
  let ctm = viewportTransform;

  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    if (fn === ops.save) {
      stack.push(ctm);
    } else if (fn === ops.restore) {
      ctm = stack.pop() ?? ctm;
    } else if (fn === ops.transform) {
      ctm = mul(ctm, Array.from(list.argsArray[i] as ArrayLike<number>));
    } else if (fn === ops.constructPath) {
      const args = list.argsArray[i] as [number, unknown, ArrayLike<number> | undefined];
      if (!painted.has(args[0]) || !args[2]) continue;
      const mm = Array.from(args[2]);
      if (mm.length < 4 || mm.some((v) => !Number.isFinite(v))) continue;
      const r = boundsUnder(ctm, mm);
      if (isRule(r)) rules.push(r);
      else if (isVerticalRule(r)) verticals.push(r);
      else if (outlined.has(args[0]) && isBox(r)) boxes.push(r);
    }
  }
  return { rules, verticals, boxes };
}
