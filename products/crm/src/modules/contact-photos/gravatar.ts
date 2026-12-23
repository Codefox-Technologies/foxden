import { safeGet } from "@/modules/brand-kit/scrape";
import { gravatarUrl } from "@/modules/contacts/avatar";
import { portraitData } from "./scrape";

/** Only the hash of the address leaves this server. Run only while gravatar_photos is on. */
export async function gravatarPhoto(email: string): Promise<{ data: string; pageUrl: string; imageUrl: string } | null> {
  const imageUrl = gravatarUrl(email, 192);
  if (!imageUrl) return null;
  const res = await safeGet(imageUrl, "image/*", 1_000_000);
  if (!res.ok || !/^image\//i.test(res.contentType)) return null;
  const data = await portraitData(res.body);
  return data ? { data, pageUrl: imageUrl, imageUrl } : null;
}
