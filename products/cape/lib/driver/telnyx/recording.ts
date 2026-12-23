import type { DeleteRecording, DownloadRecording } from "@/lib/driver/types";
import { RECORDING_DOWNLOAD_MS } from "@/lib/driver/recording-download";
import { isNotFound, type TelnyxApi } from "./api";

/**
 * A recording's media link is pre-signed and expires after ~10 minutes, so it is never stored: each import pass asks the API for a fresh one. The API key
 * goes to the API only, never to the media host; the URL must be https, and redirects are refused. A 404 from the API, or a recording not `completed`
 * yet, is "not ready". So is a refusal from the media host (the link may have expired), until `attempts` fetches have been refused. A voicemail is WAV;
 * a REST-started call recording is MP3 only, so the import decodes by content.
 */
export type MediaTransport = (url: string) => Promise<{ status: number; body: Buffer }>;

/**
 * The most of one recording read into memory: about four hours of two-channel 8 kHz WAV. A bigger body is refused
 * rather than buffered.
 */
const MAX_RECORDING_BYTES = 512 * 1024 * 1024;

export async function httpMedia(url: string, maxBytes = MAX_RECORDING_BYTES): Promise<{ status: number; body: Buffer }> {
  const res = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(RECORDING_DOWNLOAD_MS) });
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

export interface MediaRetry { attempts: number; backoffMs: number }
const MEDIA_RETRY: MediaRetry = { attempts: 6, backoffMs: 10_000 };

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
 * Only ever called for a recording whose audio Cape holds and has just re-verified. A 404 is "already gone"; anything else throws and the next pass asks
 * again. It runs beside the tick, never in it.
 */
export function telnyxRecordingDelete(api: TelnyxApi, accountSid: string): DeleteRecording {
  return async ({ scope, id }) => {
    if (scope !== accountSid) throw new Error("recording_account_mismatch");
    try { await api.delete(`/v2/texml/Accounts/${encodeURIComponent(accountSid)}/Recordings/${encodeURIComponent(id)}.json`); return "deleted"; }
    catch (error) { if (isNotFound(error)) return "absent"; throw error; }
  };
}
