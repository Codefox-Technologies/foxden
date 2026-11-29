import { Agent } from "undici";
import { hostIsPublic, isBlocked, outboundAgentOptions } from "@codefox/shared/net/outbound";

/**
 * Fennec's outbound fetches of attacker-influenced URLs (CloudTalk
 * recording/transcript links, the brand-kit scraper, push endpoints) go
 * through the suite guard in `@codefox/shared/net/outbound`: `hostIsSafe`
 * as the cheap pre-check, then `ssrfSafeAgent`, which validates and dials
 * one resolution so a rebinding host cannot switch address in between.
 * Fetch with `redirect: "manual"` and re-check every hop yourself: Node
 * skips the agent's lookup for an IP-literal host.
 */

export const hostIsSafe = (host: string): Promise<boolean> => hostIsPublic(host);

/** True for an address no outbound fetch may reach (unparseable included). */
export const isPrivateIp = (ip: string): boolean => isBlocked(ip);

/**
 * Anti-OOM backstop for the body read, enforced mid-stream by undici. Sized
 * just above the 25MB audio cap (TRANSCRIBE_MAX_AUDIO_BYTES in transcription.ts) so a
 * finite oversized body still lands on the app-level "too large" skip.
 */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export const ssrfSafeAgent = new Agent(outboundAgentOptions({ maxResponseSize: MAX_RESPONSE_BYTES }));
