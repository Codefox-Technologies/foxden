/**
 * Marks with a shape (palette.ts): a disc, a square or a diamond, so a space's colour has its outline as a second
 * cue, for every reader and in any grey of a print. Each is @sigma/node-border's program (rings, a sliver of white, a fill) with one change: the
 * fragment's distance from the centre is measured in the mark's own shape, so every ring follows the outline
 * and the pointer hits the shape itself. A square and a diamond cover a disc's area, so no kind looks heavier
 * than another. The node's `shape` attribute picks it (`SHAPES`); unset is a disc.
 *
 * It patches the program's shader source, so a change in @sigma/node-border that moves the lines it patches
 * throws here rather than drawing every mark as a disc.
 */
import type { createNodeBorderProgram } from "@sigma/node-border";
import type { NodeProgramType } from "sigma/rendering";
import { SHADE, SHAPES } from "./palette";

/** A square's half side and a diamond's half diagonal, as a share of a disc's radius of the same area. */
export const SQUARE_HALF = Math.sqrt(Math.PI) / 2;
export const DIAMOND_HALF = Math.sqrt(Math.PI / 2);
/** How far the program's triangle reaches past the disc it was made for: far enough for a square's corner or a diamond's point. */
const REACH = 1.3;

function patch(source: string, find: string, replace: string): string {
  if (!source.includes(find)) throw new Error(`@sigma/node-border changed: no "${find}" to patch`);
  return source.replace(find, replace);
}

interface Definition {
  VERTEX_SHADER_SOURCE: string;
  FRAGMENT_SHADER_SOURCE: string;
  ATTRIBUTES: Array<{ name: string; size: number; type: number; normalized?: boolean }>;
}
interface Internals {
  getDefinition(): Definition;
  processVisibleItem(nodeIndex: number, start: number, data: Record<string, unknown>): void;
  array: Float32Array;
  STRIDE: number;
}

/**
 * A mark lit from the top: the fill (the program's last border, a vertex colour) brightens by `SHADE` at the top of the
 * disc and darkens by it at the bottom, a vertical ramp in the fragment. It is the only fill with a gradient; a rim and
 * a ring keep their flat colour.
 */
function lightFromTop(fragment: string): string {
  const fills = [...fragment.matchAll(/borderColor_(\d+)\.a \*= bias;/g)];
  const last = fills.at(-1);
  if (!last) throw new Error("@sigma/node-border changed: no fill colour to light");
  const lit = `\n  borderColor_${last[1]}.rgb *= 1.0 + ${SHADE.toFixed(3)} * clamp(v_diffVector.y / v_radius, -1.0, 1.0);`;
  return fragment.replace(last[0], last[0] + lit);
}

/** `create`'s program, its marks shaped by each node's `shape`. `create` comes from the browser's import of @sigma/node-border. */
export function shapedProgram(create: typeof createNodeBorderProgram, options: Parameters<typeof createNodeBorderProgram>[0], lit = false): NodeProgramType {
  const Base = create(options) as unknown as new (...args: ConstructorParameters<NodeProgramType>) => Internals;
  class Shaped extends Base {
    getDefinition(): Definition {
      const def = super.getDefinition();
      let vertex = patch(def.VERTEX_SHADER_SOURCE, "attribute float a_angle;", "attribute float a_angle;\nattribute float a_shape;\nvarying float v_shape;");
      // Only a square or a diamond reaches past the disc's triangle: a disc keeps it, and draws no more pixels than before.
      vertex = patch(vertex, "vec2 diffVector = size * vec2(", `vec2 diffVector = size * (a_shape < ${(SHAPES.square - 0.5).toFixed(1)} ? 1.0 : ${REACH.toFixed(2)}) * vec2(`);
      vertex = patch(vertex, "v_radius = size / 2.0;", "v_radius = size / 2.0;\n  v_shape = a_shape;");
      // A program of one fill and no ring (dust) is generated with an empty sum of rings, "(v_radius - () )", which GLSL refuses.
      let fragment = def.FRAGMENT_SHADER_SOURCE.replace("(v_radius - () )", "(v_radius - 0.0)");
      fragment = patch(fragment, "varying float v_radius;", "varying float v_radius;\nvarying float v_shape;");
      fragment = patch(
        fragment,
        "float dist = length(v_diffVector);",
        [
          "vec2 q = abs(v_diffVector);",
          `  float dist = v_shape < ${(SHAPES.square - 0.5).toFixed(1)} ? length(v_diffVector)`,
          `    : v_shape < ${(SHAPES.diamond - 0.5).toFixed(1)} ? max(q.x, q.y) / ${SQUARE_HALF.toFixed(5)}`,
          `    : (q.x + q.y) / ${DIAMOND_HALF.toFixed(5)};`,
        ].join("\n"),
      );
      if (lit) fragment = lightFromTop(fragment);
      return { ...def, VERTEX_SHADER_SOURCE: vertex, FRAGMENT_SHADER_SOURCE: fragment, ATTRIBUTES: [...def.ATTRIBUTES, { name: "a_shape", size: 1, type: WebGLRenderingContext.FLOAT }] };
    }
    processVisibleItem(nodeIndex: number, start: number, data: Record<string, unknown>): void {
      super.processVisibleItem(nodeIndex, start, data);
      // The shape is the last attribute of the item.
      this.array[start + this.STRIDE - 1] = typeof data.shape === "number" ? data.shape : SHAPES.disc;
    }
  }
  return Shaped as unknown as NodeProgramType;
}
