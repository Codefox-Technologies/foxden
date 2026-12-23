import type { SendResult } from "@codefox/shared/email/transport.ts";
import type { MailServiceKind, MailServiceReports, MailReportsSettings, MailServiceSettings } from "@/lib/db/schema";
import type { GrowthMail } from "@/lib/email/transport";
import type { ServiceSecrets } from "../box";

/** Every driver throws the provider's own refusal, which `lib/campaigns/classify.ts` reads. */

export interface DriverService {
  id: string;
  kind: MailServiceKind;
  practice: boolean;
  settings: MailServiceSettings;
  reports: MailServiceReports;
  reportsSettings: MailReportsSettings;
}

/** Never a key. */
export interface CheckFound {
  ok: boolean;
  words: string;
  /** A second, where the provider says (SES). */
  maxRate: number | null;
  facts: Record<string, string | number | boolean | null>;
  cause?: "key" | "setup" | "outage" | "reputation" | "capacity";
}

export interface Driver {
  send(service: DriverService, secrets: ServiceSecrets, msg: GrowthMail): Promise<SendResult>;
  check(service: DriverService, secrets: ServiceSecrets): Promise<CheckFound>;
}
