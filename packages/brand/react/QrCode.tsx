import type { ComponentProps } from "react";
import { cx } from "./cx";
import { QR_QUIET as QUIET, qrModulesPath } from "./qr-path";


/**
 * Dark on white with a white quiet zone of four modules whatever the theme: a scanner reads contrast. `label` says
 * what it opens, not "QR code". The product encodes the address. Print it at least 2 cm wide. Server-renderable.
 */
export interface QrCodeProps extends Omit<ComponentProps<"figure">, "children"> {
  /** The code's grid, row by row: `true` is a dark module. Square. */
  modules: readonly (readonly boolean[])[];
  /** What a screen reader hears: what the code opens ("QR code for l.larkmoor-supply.com/open-day"). */
  label: string;
  /** Its side on screen, in CSS pixels; defaults to 192. */
  size?: number;
}

/** Draws a QR code from its grid of modules, dark on white with its quiet zone, named for what it opens. */
export function QrCode({ modules, label, size = 192, className, ...props }: QrCodeProps) {
  const side = modules.length + QUIET * 2;
  return (
    <figure {...props} className={cx("fx-qr", className)}>
      <svg role="img" aria-label={label} viewBox={`0 0 ${side} ${side}`} width={size} height={size} shapeRendering="crispEdges" className="fx-qr-code">
        <rect width={side} height={side} fill="white" />
        <path fill="black" d={qrModulesPath(modules)} />
      </svg>
    </figure>
  );
}
