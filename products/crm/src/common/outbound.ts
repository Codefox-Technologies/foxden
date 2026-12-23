import { Agent } from "undici";
import { hostIsPublic, outboundAgentOptions } from "@codefox/shared/net/outbound";

/**
 * For URLs an outsider can influence: `hostIsSafe` is the cheap pre-check, then `ssrfSafeAgent`, which
 * validates and dials one resolution so a rebinding host cannot switch address in between. Fetch with
 * `redirect: "manual"` and re-check every hop yourself: Node skips the agent's lookup for an IP-literal
 * host.
 */

export const hostIsSafe = (host: string): Promise<boolean> => hostIsPublic(host);

/**
 * Enforced mid-stream by undici. Just above the 25MB audio cap (TRANSCRIBE_MAX_AUDIO_BYTES in
 * transcription.ts), so a finite oversized body still lands on the app-level "too large" skip.
 */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export const ssrfSafeAgent = new Agent(outboundAgentOptions({ maxResponseSize: MAX_RESPONSE_BYTES }));
