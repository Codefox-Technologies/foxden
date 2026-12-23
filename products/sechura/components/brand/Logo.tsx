import { PRODUCT_NAME } from "@/lib/product";
import { LOCKUP } from "./lockup-geometry";

/**
 * Both are drawn by scripts/brand/identity.py. The lockup is inline rather than an <img>, so it follows the
 * in-app theme switch (data-theme), which a <picture> media query cannot see.
 */
export function SechuraMark({ size = 24 }: { size?: number }) {
  return <img className="sx-mark" src="/brand/sechura.svg" alt="" aria-hidden="true" draggable={false} width={size} height={size} />;
}

/**
 * "Codefox" stays in the parent orange: never restyle it into twilight. public/brand/byline{,-dark}.svg are
 * byte-identical copies of packages/brand/assets/lockups. Both are drawn, and app/wl-base.css shows the one
 * for the theme. Never in the same view as CodefoxWordmark.
 */
export function ByCodefox({ height = 14 }: { height?: number }) {
  const width = Math.round(height * BYLINE_ASPECT * 10) / 10;
  return (
    <span className="sx-byline">
      <img className="sx-cf-light" src="/brand/byline.svg" alt="by Codefox" width={width} height={height} draggable={false} />
      <img className="sx-cf-dark" src="/brand/byline-dark.svg" alt="" aria-hidden="true" width={width} height={height} draggable={false} />
    </span>
  );
}

/** The byline's own viewBox, 114.7 by 21.7. */
const BYLINE_ASPECT = 114.7 / 21.7;

export function SechuraLockup({ height = 20 }: { height?: number }) {
  const { viewBox, aspect, head, shift, name, descriptor } = LOCKUP;
  return (
    <svg className="sx-lockup" role="img" aria-label={PRODUCT_NAME} viewBox={viewBox} height={height} width={Math.round(height * aspect * 10) / 10}>
      <image href="/brand/sechura.svg" x={head.x} y={head.y} width={head.size} height={head.size} />
      <g transform={`translate(${shift} 0)`}>
        <path className="sx-lockup-name" d={name} />
        <path className="sx-lockup-desc" d={descriptor} />
      </g>
    </svg>
  );
}
