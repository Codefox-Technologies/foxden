import { document, element } from "@/lib/driver/xml";

/**
 * Silence for an agent in her own outbound room: without a `waitUrl` Telnyx plays its own waiting music to a member whose conference has not started, under
 * the console's ring. `WAIT_LOOPS` plays of 4 s cover two minutes, past the agent's join limit, the dispatch and the longest ring together. Public, no
 * input, bounded work.
 */
const RATE = 8000;
const SECONDS = 4;
const WAIT_LOOPS = 30;
const WAIT_DOCUMENT_PATH = "/api/voice/telnyx/wait-quiet";
const WAIT_AUDIO_PATH = "/api/voice/telnyx/wait-audio";
const at = (baseUrl: string, path: string) => `${baseUrl.replace(/\/$/, "")}${path}`;

export const quietWaitUrl = (baseUrl: string) => at(baseUrl, WAIT_DOCUMENT_PATH);

export function quietWaitDocument(baseUrl: string): string {
  return document([element("Play", { loop: String(WAIT_LOOPS) }, [at(baseUrl, WAIT_AUDIO_PATH)])]);
}

let cached: Uint8Array | null = null;
export function quietWav(): Uint8Array {
  if (cached) return cached;
  const dataBytes = RATE * SECONDS * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const ascii = (offset: number, s: string) => { for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i); };
  ascii(0, "RIFF"); view.setUint32(4, 36 + dataBytes, true); ascii(8, "WAVE");
  ascii(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, "data"); view.setUint32(40, dataBytes, true);
  cached = out;
  return out;
}
