import { renderPdf, type RenderRefusal } from "@codefox/shared/render/client.ts";
import { env } from "@/lib/config/env";
import { DomainError } from "@/lib/core/errors";
import { PageSettings, type PageSettingsT } from "./template";

export interface RenderOutput { pdf: Buffer; pages: number }
export interface RendererClient { render(html: string, page: PageSettingsT): Promise<RenderOutput> }

export class RendererUnavailable extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = "RendererUnavailable"; }
}

const refusals: Record<RenderRefusal, [string, string]> = {
  "too-many-pages": ["page_limit", "The document is longer than 50 pages."],
  deadline: ["timeout", "The document took longer than 30 seconds to render."],
  "out-of-memory": ["memory_limit", "The document needs more memory to render."],
  "too-large": ["too_large", "The document is too large to render."],
  crashed: ["render_failed", "The document could not be rendered."],
  refused: ["invalid", "The document's page settings are invalid."],
};

function refusal(reason: RenderRefusal): never {
  const [renderError, message] = refusals[reason];
  throw new DomainError("validation", message, { renderError });
}

const footer = '<div style="width:100%;font-size:8px;text-align:center;font-family:sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>';

export function suiteRenderer(url: string): RendererClient {
  return {
    async render(html, settings) {
      if (Buffer.byteLength(html) > 20 * 1024 ** 2) refusal("too-large");
      const parsed = PageSettings.safeParse(settings);
      if (!parsed.success) refusal("refused");
      const { format, landscape, margin, pageNumbers } = parsed.data;
      const units = { mm: 1, cm: 10, in: 25.4, px: 25.4 / 96 };
      const mm = parseFloat(margin) * units[margin.slice(-2) as keyof typeof units];
      // Chromium honours the template's paper, even for Legal, A3 and A5, only with CSS page sizing.
      const css = `<style>@page { size: ${format} ${landscape ? "landscape" : "portrait"}; margin: ${mm}mm; }</style>`;
      const answer = await renderPdf(url, {
        html: html.replace("</head>", css + "</head>"),
        page: { size: format === "Letter" ? "Letter" : "A4", cssPageSize: true, ...(pageNumbers && { footer }) },
        timeoutMs: 30_000, maxPages: 50,
      }, { maxBytes: 21 * 1024 ** 2 }).catch(() => {
        throw new RendererUnavailable("The document renderer is unavailable.", "connect");
      });
      if (!answer.ok) refusal(answer.error);
      const { pdf, pages } = answer;
      if (!Number.isInteger(pages) || pages < 1 || !pdf.subarray(0, 5).equals(Buffer.from("%PDF-")))
        throw new RendererUnavailable("Invalid PDF response.", "protocol");
      if (pages > 50) refusal("too-many-pages");
      if (pdf.length > 50 * 1024 ** 2) refusal("too-large");
      return { pdf, pages };
    },
  };
}

const g = globalThis as unknown as { __sechuraRenderer?: RendererClient };

export function renderer(): RendererClient {
  if (g.__sechuraRenderer) return g.__sechuraRenderer;
  const url = env().RENDERER_URL;
  if (!url) throw new RendererUnavailable("No document renderer is configured (RENDERER_URL).", "unconfigured");
  return (g.__sechuraRenderer = suiteRenderer(url));
}
