/**
 * A product's side of the suite's PDF renderer (`packages/renderer`): one POST, one PDF or
 * one refusal. Library was the first caller; any product that runs a copy of the renderer image calls it through this.
 *
 * A refusal is the page's own (`deadline`, `out-of-memory`, `crashed`, `too-many-pages`, or a page
 * heavier than `maxBytes`, refused here before it is sent) and is never tried again; a renderer that
 * does not answer throws `RendererUnreachable`, which the caller's job lane may try again.
 */

export type Paper = "A4" | "Letter";

/** The page options the renderer takes (packages/renderer/server.mjs). Margins are in mm. */
export interface RenderPage {
  size: Paper;
  landscape?: boolean;
  margin?: { top: number; right: number; bottom: number; left: number };
  /** Chromium's header template (`pageNumber`, `totalPages`, `title` classes work in it). */
  header?: string;
  /** Chromium's footer template. */
  footer?: string;
  /** The page's own `@page` decides the paper. */
  cssPageSize?: boolean;
}

export interface RenderJob {
  html: string;
  page: RenderPage;
  timeoutMs: number;
  maxPages: number;
}

/** What made a PDF: the renderer's build, its browser and the image it ran in. */
export interface RendererProvenance {
  build: string;
  chromium: string;
  image: string | null;
}

export type RenderRefusal = "deadline" | "out-of-memory" | "crashed" | "too-many-pages" | "too-large" | "refused";

export type RenderAnswer =
  | { ok: true; pdf: Buffer; pages: number; blocked: number; renderer: RendererProvenance }
  | { ok: false; error: RenderRefusal; message: string; pages?: number };

/** The renderer did not answer, or answered as broken: worth trying again later. */
export class RendererUnreachable extends Error {}

const REFUSALS: readonly RenderRefusal[] = ["deadline", "out-of-memory", "crashed", "too-many-pages", "too-large"];

/** How long past the render's own deadline the request may take: the browser's start, the PDF's way back. */
export const ANSWER_GRACE_MS = 30_000;

export async function renderPdf(url: string, job: RenderJob, opts: { maxBytes: number; fetchImpl?: typeof fetch }): Promise<RenderAnswer> {
  const body = JSON.stringify(job);
  const size = Buffer.byteLength(body);
  if (size > opts.maxBytes) {
    return { ok: false, error: "too-large", message: `With its images written in, the page is ${Math.ceil(size / 1024 / 1024)} MB, over the ${Math.round(opts.maxBytes / 1024 / 1024)} MB a render may send.` };
  }
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`${url}/render`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(job.timeoutMs + ANSWER_GRACE_MS),
    });
  } catch (err) {
    throw new RendererUnreachable(`the renderer at ${url} did not answer: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (res.status === 200 && res.headers.get("content-type") === "application/pdf") {
    const pdf = Buffer.from(await res.arrayBuffer());
    return {
      ok: true,
      pdf,
      pages: Number(res.headers.get("x-render-pages") ?? 0),
      blocked: Number(res.headers.get("x-render-blocked") ?? 0),
      renderer: { build: res.headers.get("x-renderer-build") ?? "unknown", chromium: res.headers.get("x-renderer-chromium") ?? "unknown", image: res.headers.get("x-renderer-image") },
    };
  }
  const answer = (await res.json().catch(() => null)) as { error?: string; message?: string; pages?: number } | null;
  const error = REFUSALS.find((r) => r === answer?.error);
  if ((res.status === 422 || res.status === 413) && error) return { ok: false, error, message: answer?.message ?? error, ...(answer?.pages ? { pages: answer.pages } : {}) };
  // A render the caller sent wrong: trying it again would be refused the same way.
  if (res.status === 400) return { ok: false, error: "refused", message: `The renderer refused the request: ${answer?.message ?? "bad request"}` };
  throw new RendererUnreachable(`the renderer answered ${res.status}${answer?.message ? `: ${answer.message}` : ""}`);
}
