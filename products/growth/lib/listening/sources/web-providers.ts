import { z } from "zod";
import { openSourceSecrets } from "./box";

const access = z.object({
  provider: z.enum(["brave", "perplexity"]),
  key: z.string().regex(/^[!-~]{1,1024}$/),
  storageAllowed: z.literal(true),
  monitors: z.record(z.string().trim().min(1).max(200), z.string().regex(/^mon_[a-zA-Z0-9_-]{1,100}$/)),
}).refine(value => value.provider === "perplexity" || !Object.keys(value.monitors).length);

export type WebAccess = z.infer<typeof access>;

export function webAccess(credentialBox: string | null): WebAccess | null {
  const parsed = access.safeParse(openSourceSecrets("web_search", credentialBox));
  return parsed.success ? parsed.data : null;
}

export function searchSettings(key: string, input?: { provider: string; storageAllowed: boolean; monitors: string }) {
  if (!input?.storageAllowed) return { error: "Confirm your agreement allows saving result links and sending watch terms." };
  const monitors = new Map<string, string>();
  for (const raw of input.monitors.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const split = raw.lastIndexOf("=");
    const term = raw.slice(0, split).trim();
    if (split < 1 || monitors.has(term) || Object.hasOwn(Object.prototype, term)) return { error: "Use one watch term and monitor ID per line, separated by =." };
    monitors.set(term, raw.slice(split + 1).trim());
  }
  const parsed = access.safeParse({ key, provider: input.provider, storageAllowed: input.storageAllowed, monitors: Object.fromEntries(monitors) });
  return parsed.success ? parsed.data : { error: "Choose a provider and check its key. Only Perplexity accepts monitor IDs beginning with mon_." };
}
