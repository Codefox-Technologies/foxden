/** Display-only crop of stored logo artwork. Does not change the brand kit. */
export function logoPixels(pixels: Uint8ClampedArray, width: number, height: number) {
  let transparent = false;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i]! < 240) { transparent = true; break; }
  }
  const background = [pixels[0]!, pixels[1]!, pixels[2]!];
  let left = width, top = height, right = -1, bottom = -1, light = 0, count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3]! < 32) continue;
      if (!transparent && Math.max(...background.map((v, c) => Math.abs(pixels[i + c]! - v))) < 24) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x); bottom = Math.max(bottom, y);
      light += .2126 * pixels[i]! + .7152 * pixels[i + 1]! + .0722 * pixels[i + 2]!;
      count++;
    }
  }
  // Empty or single-colour placeholders should show the company monogram.
  if (!count) return null;
  return { left, top, width: right - left + 1, height: bottom - top + 1, dark: transparent && light / count > 190 };
}
