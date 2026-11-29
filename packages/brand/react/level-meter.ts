/**
 * Paints a `LevelMeter` (LevelMeter.tsx) off the main thread. Promoted from Cape Calls' call meters (review 1b I2 there).
 *
 * Each meter is a canvas whose drawing is handed to one small worker
 * (`transferControlToOffscreen`). A frame drawn there goes straight to the
 * compositor, so a level change costs the main thread one `postMessage`, not
 * a style, paint, layerize and commit pass over the whole page. Measured with
 * speech-like levels at 10 Hz: moving DOM layers cost about +27 ms/s at 4×
 * throttle, and a main-thread canvas about +9 ms/s of real main-thread CPU.
 *
 * Where a browser has no OffscreenCanvas, or a worker cannot start, the same
 * drawing runs on the main thread. The lit segment count is kept on the canvas
 * as `meterLit` (a plain property, which nothing renders) for a product's browser checks,
 * because a transferred canvas cannot be read back.
 *
 * A meter that mounts again is a new canvas, and the worker holds its half of every one it is given. Once a meter's
 * canvas is gone from the page (collected after it unmounts), the worker is told to let go of it and its drawing buffer;
 * until that was done (Cape's renderer memory) it kept every call's pair for the whole run, ~0.15 MB a call.
 */
type Painted = HTMLCanvasElement & { meterLit?: number };
type Ink = { key: string; fill: string; peak: string; w: number; h: number };

// The worker: one 2D context per canvas id; draws one bar (CSS cuts it into segments) and the peak segment; `drop`
// forgets a canvas whose meter is gone, its buffer emptied first.
const SOURCE = `const m={};onmessage=e=>{const d=e.data;if(d.canvas){m[d.id]={c:d.canvas,x:d.canvas.getContext("2d")};return}
const t=m[d.id];if(!t)return;if(d.drop){t.c.width=t.c.height=0;delete m[d.id];return}if(d.ink){t.c.width=d.ink.w;t.c.height=d.ink.h;t.i=d.ink}const c=t.c,x=t.x,s=c.width/d.n;
x.clearRect(0,0,c.width,c.height);x.fillStyle=t.i.fill;x.fillRect(0,0,Math.round(d.lit*s),c.height);
if(d.peak){x.fillStyle=t.i.peak;x.fillRect(Math.round((d.peak-1)*s),0,Math.ceil(s),c.height)}}`;

let worker: Worker | null | undefined;
const ids = new WeakMap<HTMLCanvasElement, number>();
const inks = new WeakMap<HTMLCanvasElement, Ink>();
const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
let nextId = 0;
/** A transferred canvas the page has let go of (its meter unmounted, then collected): the worker drops its half. */
const released = typeof FinalizationRegistry === "function" ? new FinalizationRegistry<number>(id => worker?.postMessage({ id, drop: true })) : null;

function offscreen(canvas: HTMLCanvasElement): number | null {
  const known = ids.get(canvas);
  if (known !== undefined) return known;
  if (worker === undefined) {
    try {
      worker = typeof OffscreenCanvas === "function" && "transferControlToOffscreen" in canvas
        ? new Worker(URL.createObjectURL(new Blob([SOURCE], { type: "text/javascript" }))) : null;
    } catch { worker = null; }
  }
  if (!worker) return null;
  try {
    const id = nextId++, control = canvas.transferControlToOffscreen();
    worker.postMessage({ id, canvas: control }, [control]);
    ids.set(canvas, id);
    released?.register(canvas, id);
    return id;
  } catch { return null; }
}

/**
 * Draws `lit` of `n` segments and, when `peak` is not 0, the peak segment (1-based). `theme` is any string that changes
 * when the page's colours do: the lit and peak colours are read from the canvas's CSS (`color`, `border-top-color`)
 * only when it changes, or the canvas is resized.
 */
export function paintMeter(canvas: HTMLCanvasElement, n: number, lit: number, peak: number, theme: string): void {
  const w = canvas.clientWidth;
  if (!w) return;
  let ink = inks.get(canvas);
  const fresh = !ink || ink.key !== theme || ink.w !== Math.round(w * (devicePixelRatio || 1));
  if (fresh) {
    const style = getComputedStyle(canvas), dpr = devicePixelRatio || 1;
    inks.set(canvas, ink = { key: theme, fill: style.color, peak: style.borderTopColor, w: Math.round(w * dpr), h: Math.round(canvas.clientHeight * dpr) });
  }
  (canvas as Painted).meterLit = lit;
  const id = offscreen(canvas);
  if (id !== null) { worker!.postMessage({ id, n, lit, peak, ...(fresh ? { ink } : {}) }); return; }
  let ctx = contexts.get(canvas);
  if (fresh || !ctx) {
    ctx = canvas.getContext("2d") ?? undefined;
    if (!ctx) return;
    contexts.set(canvas, ctx);
    canvas.width = ink!.w; canvas.height = ink!.h;
  }
  const seg = canvas.width / n;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = ink!.fill;
  ctx.fillRect(0, 0, Math.round(lit * seg), canvas.height);
  if (peak) { ctx.fillStyle = ink!.peak; ctx.fillRect(Math.round((peak - 1) * seg), 0, Math.ceil(seg), canvas.height); }
}
