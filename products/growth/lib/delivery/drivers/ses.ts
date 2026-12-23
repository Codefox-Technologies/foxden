import { ProviderSendError } from "@codefox/shared/email/provider-error.ts";
import { sendSesEmail, sesAccount, sesConfigurationSet, type SesOptions } from "@codefox/shared/email/ses.ts";
import type { ServiceSecrets } from "../box";
import { deliveryFetch } from "./seams";
import type { CheckFound, Driver, DriverService } from "./types";

/** What SES takes for tag names and values. */
const SES_TAG = /^[A-Za-z0-9_-]{1,256}$/;

const options = (service: DriverService, secrets: ServiceSecrets): SesOptions => ({
  region: service.settings.region ?? "",
  keys: { accessKeyId: secrets.access_key_id ?? "", secretAccessKey: secrets.secret_access_key ?? "" },
  fetcher: deliveryFetch(),
});

export const sesDriver: Driver = {
  async send(service, secrets, msg) {
    const { messageId } = await sendSesEmail(
      { from: msg.from, to: msg.to, subject: msg.subject, html: msg.html, text: msg.text, replyTo: msg.replyTo, headers: msg.headers, byPerson: msg.byPerson },
      { ...options(service, secrets), configurationSet: service.settings.configuration_set, tags: msg.tags.filter((t) => SES_TAG.test(t.name) && SES_TAG.test(t.value)) },
    );
    return { outcome: "delivered_pending", messageId };
  },

  async check(service, secrets): Promise<CheckFound> {
    try {
      const account = await sesAccount(options(service, secrets));
      const set = service.settings.configuration_set ? await sesConfigurationSet(service.settings.configuration_set, options(service, secrets)) : null;
      const facts = {
        sandbox: account.sandbox,
        sending_enabled: account.sendingEnabled,
        health: account.health,
        max_send_rate: account.maxSendRate,
        quota_24h: account.max24HourSend,
        sent_24h: account.sentLast24Hours,
        configuration_set: set ? set.name : null,
      };
      const maxRate = account.maxSendRate ? Math.max(1, Math.floor(account.maxSendRate)) : null;
      if (account.health === "SHUTDOWN") return { ok: false, cause: "reputation", words: "Amazon shut this account down for sending.", maxRate, facts };
      if (!account.sendingEnabled) return { ok: false, cause: "reputation", words: "Sending is paused for this account at Amazon.", maxRate, facts };
      if (!set) return { ok: false, cause: "setup", words: `Amazon has no configuration set called ${service.settings.configuration_set}.`, maxRate, facts };
      return { ok: true, words: account.sandbox ? "Amazon answered. The account is in the sandbox." : "Amazon answered. Sending is on.", maxRate, facts };
    } catch (error) {
      return refusedCheck(error, "Amazon");
    }
  },
};

export function refusedCheck(error: unknown, who: string): CheckFound {
  if (error instanceof ProviderSendError) {
    if (error.status === undefined) return { ok: false, cause: "outage", words: `${who} could not be reached: ${error.providerMessage}`, maxRate: null, facts: {} };
    const key = error.status === 401 || error.status === 403;
    return { ok: false, cause: key ? "key" : "setup", words: `${who} refused: ${error.providerMessage}`, maxRate: null, facts: {} };
  }
  return { ok: false, cause: "outage", words: `${who} could not be reached: ${error instanceof Error ? error.message : String(error)}`, maxRate: null, facts: {} };
}
