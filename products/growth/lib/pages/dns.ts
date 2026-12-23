import { Resolver } from "node:dns/promises";
import { practiceAddresses } from "@/lib/practice-guard/dns";
import { practiceGuardOn } from "@/lib/practice-guard/guard";

/**
 * A small port so a test hands in its answers. The box's own resolver, with a short timeout, so a slow DNS server
 * cannot hold a page open.
 */
export interface AddressPort {
  /** The host's addresses, `[]` when it has none; throws when DNS could not answer. */
  addresses(host: string): Promise<string[]>;
}

/** No such name, or no record of that type: an answer, not a failure. */
const NO_RECORD = new Set(["ENODATA", "ENOTFOUND", "NXDOMAIN", "ENONAME"]);

export function nodeAddresses(): AddressPort {
  if (practiceGuardOn()) return practiceAddresses();
  const resolver = new Resolver({ timeout: 4_000, tries: 2 });
  const read = async (lookup: () => Promise<string[]>): Promise<string[]> => {
    try {
      return await lookup();
    } catch (err) {
      if (NO_RECORD.has((err as NodeJS.ErrnoException).code ?? "")) return [];
      throw err;
    }
  };
  return {
    async addresses(host) {
      const [v4, v6] = await Promise.all([read(() => resolver.resolve4(host)), read(() => resolver.resolve6(host))]);
      return [...v4, ...v6];
    },
  };
}
