import { createHash } from "node:crypto";
import type { MailServiceKind, MailServiceSettings } from "@/lib/db/schema";
import { SUITE_SERVICE_ID } from "@/lib/db/schema";
import type { ServiceSecrets } from "./box";

/**
 * Which service and which account of it a message went to: one left in doubt is retried only under the same one, and
 * only where a retry key is honoured. A changed key is a different identity: a retry key one account holds means
 * nothing to another.
 */

const digest = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 12);

export function namedIdentity(row: { id: string; kind: MailServiceKind; practice: boolean; settings: MailServiceSettings }, secrets: ServiceSecrets | null): string {
  const s = row.settings;
  const account = row.practice
    ? "practice"
    : row.kind === "ses"
      ? `${secrets?.access_key_id ?? ""}:${s.region ?? ""}`
      : row.kind === "postmark"
        ? (secrets?.server_token ?? "")
        : `${s.host ?? ""}:${s.port ?? ""}:${s.user ?? ""}`;
  return `${row.kind}:${row.id}:${digest(account)}`;
}

const SUITE_PREFIXES = ["resend:", "smtp:"];

/** The service an identity names: the suite's row for today's strings, else the id inside it; null for none. */
export function serviceOf(identity: string | null | undefined): string | null {
  if (!identity) return null;
  // Checked first: `smtp:msv_...:<digest>` starts as the suite's SMTP string does.
  const [, id] = identity.split(":");
  if (id?.startsWith("msv_")) return id;
  if (identity === "captured" || identity === "none" || SUITE_PREFIXES.some((p) => identity.startsWith(p))) return SUITE_SERVICE_ID;
  return null;
}

/** Only Resend keeps a retry key (24 hours). Amazon SES, Postmark and SMTP have none. */
export const honoursRetryKey = (identity: string | null | undefined): boolean => Boolean(identity?.startsWith("resend:"));
