import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { FILE_MIME, fileStream } from "@/lib/guides/files";
import { downloadAllowed, downloadPageAllowed } from "@/lib/guides/guards";
import { countDownload, downloadNoticeHtml, downloadPageHtml, readDownload } from "@/lib/guides/download";
import { DOWNLOAD_TOKEN } from "@/lib/guides/tokens";
import { GUIDE_DOWNLOAD_COPY } from "@/lib/guides/words";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * `GET` counts nothing; `POST`, its button, counts one download. The token's shape is checked before anything is
 * read. Anything that is not a good link answers the expired card, never a server error.
 */
// Every header is set here (`lib/public/paths.ts` sends no framing policy for `/d/`): the page is never framed,
// and the file is a sandbox that runs nothing.
const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
} as const;

const addressOf = (req: Request): string => {
  const url = new URL(req.url);
  return `${url.origin}${url.pathname}`;
};

const page = (html: string, status: number, extra: Record<string, string> = {}) => new Response(html, { status, headers: { ...PAGE_HEADERS, ...extra } });

async function notReady(req: Request, view: { state: "expired" | "too_often"; back: string | null }): Promise<Response> {
  const words = view.state === "too_often" ? { title: GUIDE_DOWNLOAD_COPY.tooOftenTitle, body: GUIDE_DOWNLOAD_COPY.tooOftenBody } : { title: GUIDE_DOWNLOAD_COPY.expiredTitle, body: GUIDE_DOWNLOAD_COPY.expiredBody };
  return page(await downloadNoticeHtml(getDb(), addressOf(req), words, view.back), 410);
}

const busy = async (req: Request) => page(await downloadNoticeHtml(getDb(), addressOf(req), { title: GUIDE_DOWNLOAD_COPY.busyTitle, body: GUIDE_DOWNLOAD_COPY.busyBody }), 429, { "retry-after": "60" });

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  if (!DOWNLOAD_TOKEN.test(token)) return notReady(req, { state: "expired", back: null });
  if (!downloadPageAllowed(clientIp(req) ?? "unknown")) return busy(req);
  const db = getDb();
  const view = await readDownload(db, token);
  if (view.state !== "ready") return notReady(req, view);
  return page(await downloadPageHtml(db, view, addressOf(req), token), 200);
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  if (!DOWNLOAD_TOKEN.test(token)) return notReady(req, { state: "expired", back: null });
  if (!downloadAllowed(clientIp(req) ?? "unknown")) return busy(req);
  const db = getDb();
  const view = await readDownload(db, token);
  if (view.state !== "ready") return notReady(req, view);
  // The file must start to stream before the download counts (a store that cannot read it counts nothing).
  const source = fileStream(view.file).getReader();
  let first: ReadableStreamReadResult<Uint8Array>;
  try {
    first = await source.read();
  } catch {
    return busy(req);
  }
  const counted = await countDownload(db, view.requestId, new Date(), view.by);
  if (!counted) {
    await source.cancel().catch(() => undefined);
    return notReady(req, { state: "too_often", back: null });
  }
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      if (first.done) c.close();
      else c.enqueue(first.value);
    },
    async pull(c) {
      const next = await source.read();
      if (next.done) c.close();
      else c.enqueue(next.value);
    },
    cancel: () => source.cancel(),
  });
  return new Response(body, {
    headers: {
      "content-type": FILE_MIME[view.file.type],
      "content-length": String(view.file.bytes),
      "content-disposition": contentDisposition(view.file.name),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex, nofollow",
      "cache-control": "no-store",
    },
  });
}
