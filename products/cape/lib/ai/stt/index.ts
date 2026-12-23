import type { Env } from "@/lib/config/env";
import { gatewayOn } from "@/lib/ai/gateway";
import { groqGatewayAdapter } from "./groq";
import type { SttAdapter } from "./types";

/** A vendor key left in `.env` is never read. */
type SttEnv = Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">>;

export function sttAdapter(e: SttEnv, opts: { fetchImpl?: typeof fetch } = {}): SttAdapter | null {
  return gatewayOn(e) ? groqGatewayAdapter({ origin: e.CODEFOX_AUTH_ORIGIN!, secret: e.CODEFOX_AUTH_FEED_SECRET!, fetchImpl: opts.fetchImpl }) : null;
}
