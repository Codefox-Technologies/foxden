import twilio from "twilio";
import type RequestClient from "twilio/lib/base/RequestClient";

/**
 * Points the executor's REST client at a local fake provider. `base` is `CAPE_TWILIO_API_BASE`, which the env schema
 * refuses outside loopback and under production; unset changes nothing.
 */
export function experimentHttpClient(base: string | undefined, timeout: number): { httpClient?: InstanceType<typeof twilio.RequestClient> } {
  if (!base) return {};
  const target = base.replace(/\/$/, "");
  class LocalProvider extends twilio.RequestClient {
    request<T>(opts: RequestClient.RequestOptions<T>) {
      return super.request<T>({ ...opts, uri: opts.uri.replace(/^https:\/\/(api|voice|studio)(\.[a-z0-9-]+)*\.twilio\.com/, target) });
    }
  }
  return { httpClient: new LocalProvider({ timeout, autoRetry: false }) };
}
