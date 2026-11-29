import { MachineIcon } from "@/packages/brand/react/MachineLine";
import type { Look } from "./canvas";
import { INSTRUMENT, lighten, mix, RIM, TERRITORY, withAlpha, fromOklch, oklch, slotColour, slotShape } from "./palette";

/** The graph's look as the renderer takes it: the palette's inks on the dark stage, and a shadow of the stage's rim behind every name. */
export const INSTRUMENT_LOOK: Look = {
  canvas: INSTRUMENT.canvas,
  territory: TERRITORY,
  ink: INSTRUMENT.ink,
  muted: INSTRUMENT.muted,
  edge: INSTRUMENT.edge,
  dust: INSTRUMENT.dust,
  ai: INSTRUMENT.ai,
  lately: INSTRUMENT.lately,
  record: INSTRUMENT.record,
  recordRim: INSTRUMENT.recordRim,
  dimmed: INSTRUMENT.dimmed,
  select: INSTRUMENT.select,
  accent: INSTRUMENT.accent,
  accentSoft: INSTRUMENT.accentSoft,
  accentSoft2: INSTRUMENT.accentSoft2,
  accentLine: INSTRUMENT.accentLine,
  halo: withAlpha(INSTRUMENT.stageRim, 0.8),
};

/**
 * A key's mark, drawn as the map draws the thing it names: a disc in a slot's colour, lit from the top, with its darker rim;
 * a page not linked yet, its colour paled, as dust is; an agent's pale ring and the machine mark; a typed link's arrow; a record,
 * the grey tile with its product's mark.
 */
export function LegendSwatch({ slot, ring, typed, dust, mark }: { slot?: number; ring?: boolean; typed?: boolean; dust?: boolean; mark?: string }) {
  if (mark)
    return (
      <span className="lib-graph-swatch lib-graph-swatch-record" style={{ background: INSTRUMENT.record, borderColor: INSTRUMENT.recordRim }} aria-hidden>
        {mark}
      </span>
    );
  if (typed) return <span className="lib-graph-swatch lib-graph-swatch-typed" aria-hidden />;
  if (ring)
    return (
      <span className="lib-graph-swatch-agent" aria-hidden>
        <span className="lib-graph-swatch lib-graph-swatch-ring" style={{ borderColor: INSTRUMENT.ai }} />
        <MachineIcon />
      </span>
    );
  const colour = dust ? mix(slotColour(1), INSTRUMENT.canvas, INSTRUMENT.dust) : slotColour(slot ?? 0);
  const shape = slotShape(dust ? 0 : (slot ?? 0));
  const { l, c, h } = oklch(colour);
  const rim = fromOklch(Math.max(0, l - RIM.drop), c * RIM.chroma, h);
  // Lit from the top, with a 1px rim a step darker; dust is flat.
  const style = dust ? { background: colour } : { background: `linear-gradient(${lighten(colour, 0.06)}, ${lighten(colour, -0.06)})`, boxShadow: `0 0 0 1px ${rim}` };
  return <span className="lib-graph-swatch" data-shape={shape} style={style} aria-hidden />;
}

/** A form in the key (3D): the outline of the shape a kind of mark is drawn as, in the stage's muted ink. */
export function FormSwatch({ form }: { form: "cube" | "pyramid" | "coin" | "gem" | "orb" }) {
  const shape =
    form === "cube" ? <rect x="2" y="2" width="10" height="10" rx="2" />
    : form === "pyramid" ? <path d="M7 1.5 L13 12 H1 Z" strokeLinejoin="round" />
    : form === "coin" ? <rect x="1.5" y="4.5" width="11" height="5" rx="2.5" />
    : form === "gem" ? <path d="M7 1 L12.5 7 L7 13 L1.5 7 Z" strokeLinejoin="round" />
    : <circle cx="7" cy="7" r="5.5" />;
  return (
    <svg className="lib-graph-form" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      {shape}
    </svg>
  );
}
