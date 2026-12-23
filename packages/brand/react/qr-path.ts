/**
 * A QR code's dark modules as one SVG path: each row's run of neighbours as one rectangle, offset by the quiet
 * zone.
 */

/** The quiet zone, in modules: the QR standard's minimum. */
export const QR_QUIET = 4;

/** The dark modules (`true`) of a square grid, row by row, as one path's `d`, offset by `offset` modules. */
export function qrModulesPath(modules: readonly (readonly boolean[])[], offset: number = QR_QUIET): string {
  let d = "";
  modules.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) x++;
      d += `M${start + offset} ${y + offset}h${x - start}v1h${start - x}z`;
    }
  });
  return d;
}
