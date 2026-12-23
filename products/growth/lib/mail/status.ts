import type { DbOrTx } from "@/lib/db/client";
import { mailService, type MailService } from "@/lib/email/transport";
import { carries, servicesInUse } from "@/lib/delivery/router";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { dailyAllowance, type Allowance } from "./allowance";
import { listDomains } from "./domains";
import { listSenders } from "./senders";

/** Sending at a glance, for Settings, Sending and `get_sending_status`. Never a key, a password or a secret. */
export interface SendingStatus {
  mail: MailService;
  mailOn: boolean;
  services: {
    main: InUse | null;
    fallback: InUse | null;
    resting: Array<InUse & { until: Date | null }>;
    restCause: string | null;
    restingSince: Date | null;
  };
  /** Null while Growth runs alone. */
  setInAdmin: string | null;
  allowance: Allowance;
  confirmations: Allowance;
  domains: { total: number; passing: number; failing: number; unchecked: number };
  senders: { total: number; default: { id: string; name: string; email: string } | null; onFailingDomains: number };
}

/** Never a key. */
export interface InUse {
  id: string;
  name: string;
  kind: string;
  state: string;
}

export function mailSetInAdmin(): string | null {
  const setup = serverSetupUrl();
  return setup ? new URL("/server/connections#email", setup).toString() : null;
}

export async function sendingStatus(dbx: DbOrTx, now: Date = new Date()): Promise<SendingStatus> {
  const [allowance, confirmations, domains, senders, inUse] = await Promise.all([dailyAllowance(dbx, now), dailyAllowance(dbx, now, "confirmations"), listDomains(dbx), listSenders(dbx), servicesInUse(dbx)]);
  const said = (r: { id: string; name: string; kind: string; state: string } | null): InUse | null => (r ? { id: r.id, name: r.name, kind: r.kind, state: r.state } : null);
  const of = (status: string) => domains.filter((d) => d.status === status).length;
  const def = senders.find((s) => s.isDefault) ?? null;
  return {
    mail: mailService(),
    mailOn: carries(inUse),
    services: {
      main: said(inUse.main),
      fallback: said(inUse.fallback),
      resting: [inUse.main, inUse.fallback].filter((r) => r?.state === "resting").map((r) => ({ ...said(r)!, until: r!.restingUntil })),
      restCause: inUse.main?.state === "resting" ? inUse.main.restCause : null,
      restingSince: inUse.main?.state === "resting" ? inUse.main.updatedAt : null,
    },
    setInAdmin: mailSetInAdmin(),
    allowance,
    confirmations,
    domains: { total: domains.length, passing: of("passing"), failing: of("failing"), unchecked: of("unchecked") },
    senders: {
      total: senders.length,
      default: def && { id: def.id, name: def.name, email: def.email },
      onFailingDomains: senders.filter((s) => s.domainStatus !== "passing").length,
    },
  };
}
