/**
 * What each webhook event is called to a person. The event key is the contract
 * an integration matches on, so it stays visible beside the words in the form
 * and in a row's title; it is never the only thing a person reads.
 */
export const WEBHOOK_EVENT_LABEL: Record<string, string> = {
  "document.sent": "Document sent",
  "document.completed": "Everyone signed",
  "document.sealed": "Document sealed",
  "document.declined": "Document declined",
  "document.voided": "Document voided",
  "document.expired": "Document expired",
  "recipient.viewed": "Signer opened it",
  "recipient.signed": "Signer signed",
  "recipient.declined": "Signer declined",
};

export const webhookEventLabel = (event: string): string => WEBHOOK_EVENT_LABEL[event] ?? event;

/**
 * The outbound guard's refusal (`packages/shared/src/net/outbound.ts`), said to the person registering a webhook,
 * with the fix in it. Shared by Settings, Webhooks and the `create_webhook` tool.
 */
export function webhookUrlRefusal(message: string): string {
  const host = message.split(": ").pop();
  if (/did not resolve/.test(message))
    return `${host} could not be found. Check the address, or use one that resolves on the public internet.`;
  if (/routable|resolvable/.test(message))
    return `${host} is a private or local address. Webhooks go to public https addresses, and to a private one only when the server's operator names it in SUITE_EVENTS_PRIVATE_TARGETS.`;
  if (/https/.test(message)) return "Use an https:// address.";
  if (/default port/.test(message)) return "Leave the port out of the address: webhooks use the standard https port.";
  return message;
}
