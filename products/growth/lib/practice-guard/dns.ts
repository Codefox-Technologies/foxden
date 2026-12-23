import type { DnsPort } from "@/lib/mail/dns";
import type { AddressPort } from "@/lib/pages/dns";

/**
 * The practice DNS: the records every domain would carry if it were set up as Growth asks, read from no server. They
 * match the demo seed's own stand-in, so the worker's daily checks agree with it.
 */
export const PRACTICE_ADDRESS = "192.0.2.80";

export function practiceDns(): DnsPort {
  return {
    async txt(name) {
      const n = name.toLowerCase().replace(/\.$/, "");
      if (n.startsWith("_dmarc.")) return [`v=DMARC1; p=none; rua=mailto:dmarc@${n.slice("_dmarc.".length)}`];
      if (n.includes("._domainkey.")) return ["v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQ"];
      if (n.startsWith("_")) return [];
      return [`v=spf1 include:mail.${n} ~all`];
    },
    async cname() {
      return [];
    },
    async mx(name) {
      return [{ exchange: `mail.${name.toLowerCase().replace(/\.$/, "")}`, priority: 10 }];
    },
  };
}

export function practiceAddresses(): AddressPort {
  return {
    async addresses() {
      return [PRACTICE_ADDRESS];
    },
  };
}
