/**
 * Paints a `LevelMeter` off the main thread. Each meter's canvas is handed to one small worker
 * (`transferControlToOffscreen`), so a level change costs the main thread one `postMessage`, not a paint pass over
 * the page. Without OffscreenCanvas, or when a worker cannot start, the same drawing runs on the main thread.
 * The lit count is kept on the canvas as `meterLit` for browser checks, because a transferred canvas cannot be
 * read back. Once a meter's canvas is collected the worker must be told to drop its half, or it keeps the drawing
 * buffer for the whole run.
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
 * Draws `lit` of `n` segments and, when `peak` is not 0, the peak segment (1-based). `theme` is any string that
 * changes when the page's colours do: the colours are read from the canvas's CSS (`color`, `border-top-color`)
 * only then, or when the canvas is resized.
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
