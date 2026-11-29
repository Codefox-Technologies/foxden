/**
 * The suite's renderer client (`render/client.ts`, over packages/renderer). Each `it` pins how one
 * answer is read, because a product's job lane retries on `RendererUnreachable` and never on a
 * refusal: reading a refusal as unreachable renders a doomed page again and again, and reading an
 * outage as a refusal fails a PDF that would have printed a minute later.
 */
import { describe, expect, it, vi } from "vitest";
import { RendererUnreachable, renderPdf, type RenderJob } from "../src/render/client.ts";

const job: RenderJob = { html: "<p>hi</p>", page: { size: "A4" }, timeoutMs: 1_000, maxPages: 10 };
const opts = (fetchImpl: typeof fetch, maxBytes = 1024 * 1024) => ({ maxBytes, fetchImpl });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("renderPdf", () => {
  it("returns the PDF with its page count and provenance", async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70]), {
      status: 200,
      headers: { "content-type": "application/pdf", "x-render-pages": "3", "x-render-blocked": "1", "x-renderer-build": "abc", "x-renderer-chromium": "156", "x-renderer-image": "img:1" },
    }));
    const answer = await renderPdf("http://renderer:3482", job, opts(fetchImpl as unknown as typeof fetch));
    expect(answer).toEqual({ ok: true, pdf: Buffer.from("%PDF"), pages: 3, blocked: 1, renderer: { build: "abc", chromium: "156", image: "img:1" } });
    expect(fetchImpl).toHaveBeenCalledWith("http://renderer:3482/render", expect.objectContaining({ method: "POST", body: JSON.stringify(job) }));
  });

  it("refuses a page over the size cap before sending it", async () => {
    const fetchImpl = vi.fn();
    const answer = await renderPdf("http://r", { ...job, html: "x".repeat(2048) }, opts(fetchImpl as unknown as typeof fetch, 1024));
    expect(answer).toMatchObject({ ok: false, error: "too-large" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reads the page's own refusal as final, not as an outage", async () => {
    const answer = await renderPdf("http://r", job, opts((async () => json(422, { error: "too-many-pages", message: "600 pages", pages: 600 })) as unknown as typeof fetch));
    expect(answer).toEqual({ ok: false, error: "too-many-pages", message: "600 pages", pages: 600 });
  });

  it("reads a bad request as refused, which retrying would not change", async () => {
    const answer = await renderPdf("http://r", job, opts((async () => json(400, { message: "no html" })) as unknown as typeof fetch));
    expect(answer).toMatchObject({ ok: false, error: "refused" });
  });

  it("throws RendererUnreachable when nothing answers, or when the renderer answers as broken", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    await expect(renderPdf("http://r", job, opts(down))).rejects.toBeInstanceOf(RendererUnreachable);
    const broken = (async () => json(503, { message: "starting" })) as unknown as typeof fetch;
    await expect(renderPdf("http://r", job, opts(broken))).rejects.toBeInstanceOf(RendererUnreachable);
    // A 422 naming no refusal the client knows is not trusted as the page's own.
    const odd = (async () => json(422, { error: "something-else" })) as unknown as typeof fetch;
    await expect(renderPdf("http://r", job, opts(odd))).rejects.toBeInstanceOf(RendererUnreachable);
  });
});
