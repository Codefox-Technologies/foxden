import type { DeleteRecording, DownloadRecording } from "@/lib/driver/types";
import { isNotFound, type TelnyxApi } from "./api";

/**
 * RC-5/RC-6 on Telnyx (DR G4). A recording's media link is a pre-signed URL
 * that expires ~10 minutes after it is issued, so it is never stored: each
 * import pass asks the TeXML API for the recording (`GET …/Recordings/{sid}.json`)
 * and downloads its `media_url` at once. RC-6 becomes "only the host the API
 * just named": the API key goes to the API only, never to the media host, the
 * media URL must be https, and redirects are refused.
 *
 * A 404 from the API, or a recording that is not `completed` yet, is "not
 * ready" (the import tries again next pass). There is no `RequestedChannels`:
 * the channel count is fixed when the recording is made (`channels="single"`
 * in every Telnyx voicemail document), and the import asserts the file's
 * channel count against the profile's declaration as on Twilio. A voicemail's
 * `media_url` is the `format="wav"` rendition (8 kHz, 16-bit PCM, confirmed).
 * A REST-started call recording (profile B) documents no format and
 * is served as MP3 only (the v2 resource lists `download_urls: ['mp3']`),
 * so its link is fetched like any other and the import decodes it by content
 * (`lib/recording/mp3.ts`).
 *
 * The media host is not Telnyx's API but a third party serving a signed link,
 * so its refusal is not authoritative the way Twilio's is (DY B1): a `403`
 * (the link expired between issue and fetch), `404`/`410` or `5xx` is "not
 * ready" — the next pass asks the API for a fresh link — with exponential
 * backoff between attempts. Only once `attempts` fetches have been refused
 * does the import see the status, with a fault naming the count. The count is
 * held by this closure, so a worker restart starts it again: bounded per
 * worker, which is enough at spike volume (a durable count is RC-8's M1
 * backoff).
 */
export type MediaTransport = (url: string) => Promise<{ status: number; body: Buffer }>;

/**
 * Review M11 (security): the most of one recording read into memory — about four hours of two-channel 8 kHz WAV, far
 * past any call Cape places. A body that says it is bigger, or turns out to be, is refused rather than buffered.
 */
export const MAX_RECORDING_BYTES = 512 * 1024 * 1024;

export async function httpMedia(url: string, maxBytes = MAX_RECORDING_BYTES): Promise<{ status: number; body: Buffer }> {
  const res = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes) { await res.body?.cancel(); throw new Error("recording_too_large"); }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  for (let next = await reader?.read(); reader && next && !next.done; next = await reader.read()) {
    total += next.value.byteLength;
    if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new Error("recording_too_large"); }
    chunks.push(next.value);
  }
  return { status: res.status, body: Buffer.concat(chunks) };
}

/** How many refused media fetches a recording gets, and the first wait (doubling) between them. */
export interface MediaRetry { attempts: number; backoffMs: number }
export const MEDIA_RETRY: MediaRetry = { attempts: 6, backoffMs: 10_000 }; // 10+20+40+80+160 s ≈ 5 min

const retryable = (status: number) => status === 403 || status === 404 || status === 410 || status >= 500;
const notReady = () => ({ status: 404, body: Buffer.alloc(0) });

export function telnyxRecordingDownload(api: TelnyxApi, accountSid: string, media: MediaTransport = url => httpMedia(url),
  retry: MediaRetry = MEDIA_RETRY, now: () => number = Date.now): DownloadRecording {
  const refused = new Map<string, { attempts: number; nextAt: number }>();
  return async ({ scope, id }) => {
    if (scope !== accountSid) throw new Error("recording_account_mismatch");
    const prior = refused.get(id);
    if (prior && now() < prior.nextAt) return notReady();
    let rec: { status?: string; media_url?: string | null };
    try { rec = await api.get(`/v2/texml/Accounts/${encodeURIComponent(accountSid)}/Recordings/${encodeURIComponent(id)}.json`); }
    catch (error) { if (isNotFound(error)) return notReady(); throw error; }
    if (rec.status !== "completed" || !rec.media_url) return notReady();
    if (new URL(rec.media_url).protocol !== "https:") throw new Error("recording_media_url_refused");
    const got = await media(rec.media_url);
    if (!retryable(got.status)) { refused.delete(id); return got; }
    const attempts = (prior?.attempts ?? 0) + 1;
    if (attempts >= retry.attempts) { refused.delete(id); return { ...got, fault: `media_http_${got.status}_after_${attempts}_attempts` }; }
    refused.set(id, { attempts, nextAt: now() + retry.backoffMs * 2 ** (attempts - 1) });
    return notReady();
  };
}

/**
 * Slice 7 (DR §6 question 8): delete Telnyx's copy of a recording —
 * `DELETE /v2/texml/Accounts/{account}/Recordings/{sid}.json` (OpenAPI
 * `DeleteTeXMLCallRecording`: 204 deleted, 404 not found). The same id the
 * import downloads by. Only ever called for a recording whose audio Cape holds
 * and has just re-verified (`lib/recording/provider-copy.ts`); a 404 is
 * "already gone", anything else throws and the next pass asks again. It runs
 * beside the tick, never in it, on the download's 10 s client.
 */
export function telnyxRecordingDelete(api: TelnyxApi, accountSid: string): DeleteRecording {
  return async ({ scope, id }) => {
    if (scope !== accountSid) throw new Error("recording_account_mismatch");
    try { await api.delete(`/v2/texml/Accounts/${encodeURIComponent(accountSid)}/Recordings/${encodeURIComponent(id)}.json`); return "deleted"; }
    catch (error) { if (isNotFound(error)) return "absent"; throw error; }
  };
}
