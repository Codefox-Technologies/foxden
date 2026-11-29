import type { Env } from "@/lib/config/env";
import { gatewayOn } from "@/lib/ai/gateway";
import { groqGatewayAdapter } from "./groq";
import type { SttAdapter } from "./types";

/**
 * The speech-to-text adapter this server uses, by the suite's one AI rule (`../mode.ts`): the Codefox Admin gateway's
 * when Admin is connected (the access feed's pair), otherwise none. With none, a job fails `route_unconfigured` and
 * Settings → AI says how to connect Admin. A vendor key left in `.env` is never read.
 */
type SttEnv = Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">>;

export function sttAdapter(e: SttEnv, opts: { fetchImpl?: typeof fetch } = {}): SttAdapter | null {
  return gatewayOn(e) ? groqGatewayAdapter({ origin: e.CODEFOX_AUTH_ORIGIN!, secret: e.CODEFOX_AUTH_FEED_SECRET!, fetchImpl: opts.fetchImpl }) : null;
}
