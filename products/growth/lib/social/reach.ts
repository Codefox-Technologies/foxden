import { hostIsPublic } from "@codefox/shared/net/outbound.ts";
import { env } from "@/lib/config/env";

/**
 * Instagram takes each picture from a public https address on this server, so one whose address is private cannot
 * post to Instagram. Said before one is connected.
 */
export async function instagramCannotReach(): Promise<string | null> {
  const base = env().BASE_URL;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  const publicAddress = url.protocol === "https:" && (await hostIsPublic(url.hostname).catch(() => false));
  return publicAddress ? null : `Instagram takes each picture from this server's own address (${base}), and that address cannot be reached from the internet. Instagram posts from here would fail; Facebook Pages work. Give the server a public https address to post to Instagram.`;
}
