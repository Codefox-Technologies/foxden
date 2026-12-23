import { OutboundBlockedError, pinnedGet, resolveOutboundAddresses } from "@codefox/shared/net/outbound.ts";

/**
 * Fetches a file from the internet through the suite's outbound SSRF guard
 * (`@codefox/shared/net/outbound.ts`), never a bare `fetch`:
 * - https only, and never a single-label, `.internal`, `.local` or `localhost` name;
 * - the name is resolved once, one private address refuses the lot, and the socket dials exactly a vetted
 * address (`pinnedGet`), so a rebinding name cannot answer differently;
 * - a redirect is refused, never followed;
 * - the body is capped while it streams, and refused, never kept cut;
 * - one deadline covers connect, headers and body.
 * What came back is never echoed into an error.
 */

const SOURCE_URL_TIMEOUT_MS = 30_000;

export type SourceFetch =
  | { ok: true; bytes: Buffer }
  | { ok: false; message: string };

const refused = (message: string): SourceFetch => ({ ok: false, message });

class RedirectRefused extends Error {}

export async function fetchSourceUrl(raw: string, maxBytes: number): Promise<SourceFetch> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refused("source_url is not a valid URL.");
  }
  if (url.protocol !== "https:") return refused("source_url must be an https URL.");
  if (url.username || url.password) return refused("source_url must not carry a user name or password.");

  let addresses;
  try {
    addresses = await resolveOutboundAddresses(url.toString(), {
      subject: "source_url",
      requireHttps: true,
      refuseNonPublicHostnames: true,
      blockMulticast: true,
    });
  } catch (error) {
    if (error instanceof OutboundBlockedError) {
      return refused("source_url is not a public internet address, so it was not fetched.");
    }
    return refused("source_url could not be resolved.");
  }

  let res: Awaited<ReturnType<typeof pinnedGet>>;
  try {
    res = await pinnedGet({
      url,
      address: addresses[0]!.address,
      headers: { accept: "*/*", "user-agent": "foxden-gateway/1.0" },
      timeoutMs: SOURCE_URL_TIMEOUT_MS,
      timeoutLabel: "source_url",
      // One byte over the limit is how a body that is too large is told from one that fits exactly.
      maxBytes: maxBytes + 1,
      refuseRedirects: () => new RedirectRefused(),
    });
  } catch (error) {
    if (error instanceof RedirectRefused) {
      return refused("source_url answered with a redirect, which is not followed. Give the final URL.");
    }
    return refused("source_url could not be fetched (no answer in time, or the connection failed).");
  }
  if (res.status < 200 || res.status >= 300) {
    return refused(`source_url answered HTTP ${res.status}, so nothing was stored.`);
  }
  if (res.body.length > maxBytes) {
    return refused(`source_url's file is over ${Math.round(maxBytes / (1024 * 1024))} MB, the most one file may be.`);
  }
  return { ok: true, bytes: res.body };
}
