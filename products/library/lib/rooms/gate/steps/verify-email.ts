/**
 * Verify an email address (design §11.3, §11.4): a six-digit code to an address, through the same
 * outsider verification shares and rooms use (lib/outsiders/verify.ts, its limits and its mail). With no
 * list, the address is the one the person was invited at; with a list of addresses or domains, any address
 * it covers (their work address, say). A blocked domain of the room always wins, and the lists are read
 * again at every view, so narrowing them asks again of anyone they no longer cover. One person's, once.
 */
import { z } from "zod/v3";
import { email as mailConfig } from "@/lib/config/env";
import { normaliseAddress } from "@/lib/outsiders/verify";
import { domainOf, isBlocked, MAX_DOMAINS, parseDomains } from "@/lib/rooms/domains";
import { RoomRefusal, type RoomRow } from "@/lib/rooms/rooms";
import { newest, type GateStepKind } from "./step";
import { wordingFrom, wordingShape } from "./wording";

const schema = z.object({
  ...wordingShape,
  addresses: z.array(z.string()).max(MAX_DOMAINS),
  domains: z.array(z.string()).max(MAX_DOMAINS),
});

export type VerifyEmailConfig = z.infer<typeof schema>;

/** The house reason a choice that sends mail is not offered while none can be sent. */
export const NEEDS_EMAIL = "Needs email, which is not set up here.";

const covers = (listed: string, domain: string) => domain === listed || domain.endsWith(`.${listed}`);

/** Whether this step accepts a code to `address` from this invitee. */
export function mayVerify(room: Pick<RoomRow, "allowedDomains" | "blockedDomains">, config: VerifyEmailConfig, invitee: { email: string }, address: string): boolean {
  if (isBlocked(room, address)) return false;
  if (!config.addresses.length && !config.domains.length) return address === invitee.email;
  return config.addresses.includes(address) || config.domains.some((d) => covers(d, domainOf(address)));
}

/** Whether the visitor types an address, or is sent a code at the one they were invited at. */
export const asksForAddress = (config: VerifyEmailConfig) => config.addresses.length > 0 || config.domains.length > 0;

export const verifyEmail: GateStepKind<VerifyEmailConfig, null> = {
  kind: "verify-email",
  label: "Verify an email address",
  describe: "A code to their address proves it is theirs: the one they were invited at or gave to open the link, or any at the addresses or domains you list.",
  title: "Check your email address",
  opensFor: { default: "each_person", choices: ["each_person"] },
  connected: () => true,
  // The code goes by email: with none set up nobody can pass it (readiness L02), as with a room for one company.
  blocked: () => (mailConfig() ? null : NEEDS_EMAIL),
  source: null,
  schema,
  async configure(raw) {
    const domains = parseDomains(raw.domains ?? "");
    if (!domains.ok) throw new RoomRefusal(domains.message);
    const addresses = new Set<string>();
    for (const part of (raw.addresses ?? "").split(/[\s,;]+/).filter(Boolean)) {
      const a = normaliseAddress(part);
      if (!a) throw new RoomRefusal(`"${part.slice(0, 80)}" is not an email address. Write one per line.`);
      addresses.add(a);
    }
    if (addresses.size > MAX_DOMAINS) throw new RoomRefusal(`A list holds at most ${MAX_DOMAINS} addresses.`);
    return { ...wordingFrom(raw), addresses: [...addresses].sort(), domains: domains.domains };
  },
  prepare: async () => null,
  evaluate({ step, config, room, invitee, records }) {
    const proved = records.verifications.filter((v) => v.stepId === step.id && v.inviteeId === invitee.id && mayVerify(room, config, invitee, v.email));
    const last = newest(proved, (v) => v.verifiedAt);
    return last ? { state: "done", at: last.verifiedAt } : { state: "todo" };
  },
};
