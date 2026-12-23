import nodemailer from "nodemailer";
import type { LookupFn } from "@codefox/shared/net/outbound.ts";

/** For tests only, never a deploy setting. */

let fetchForTests: typeof fetch | null = null;
export function setDeliveryFetchForTests(fetcher: typeof fetch | null): void {
  fetchForTests = fetcher;
}
export const deliveryFetch = (): typeof fetch | undefined => fetchForTests ?? undefined;

export interface SmtpConnection {
  sendMail(options: Record<string, unknown>): Promise<{ messageId?: string } | unknown>;
  verify(): Promise<unknown>;
}
export type SmtpConnect = (options: Record<string, unknown>) => SmtpConnection;

let smtpForTests: SmtpConnect | null = null;
export function setDeliverySmtpForTests(connect: SmtpConnect | null): void {
  smtpForTests = connect;
}
export const smtpConnect: SmtpConnect = (options) => (smtpForTests ? smtpForTests(options) : (nodemailer.createTransport(options) as unknown as SmtpConnection));

let lookupForTests: LookupFn | null = null;
export function setDeliveryLookupForTests(lookup: LookupFn | null): void {
  lookupForTests = lookup;
}
export const deliveryLookup = (): LookupFn | undefined => lookupForTests ?? undefined;
