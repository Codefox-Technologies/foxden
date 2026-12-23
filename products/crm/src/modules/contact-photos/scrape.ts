import robotsParser from "robots-parser";
import sharp from "sharp";
import { safeGet } from "@/modules/brand-kit/scrape";
import { TookTooLong, within } from "@/common/time-limit";
import { httpUrl, sameSite, parsePhotoPage, uniquePhotos, type PhotoCandidate, type PhotoPerson } from "./parse";

const READ_MS = 2_000;
const USER_AGENT = "FennecBrandKit";
const decode = (body: ArrayBuffer) => new TextDecoder().decode(body);
export async function portraitData(body: ArrayBuffer): Promise<string | null> {
  try {
    const input = sharp(Buffer.from(body), { limitInputPixels: 16_000_000, animated: false });
    const meta = await input.metadata();
    if (!["jpeg", "png", "webp", "avif"].includes(meta.format ?? "") || !meta.width || !meta.height || meta.width < 80 || meta.height < 80 || meta.width / meta.height < 0.5 || meta.width / meta.height > 1.8) return null;
    // A photograph has many colours; a stand-in silhouette or a letter tile has a handful.
    const { data: thumb } = await input.clone().resize(24, 24, { fit: "cover" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const colours = new Set<number>();
    for (let i = 0; i < thumb.length; i += 3) colours.add(((thumb[i]! >> 4) << 8) | ((thumb[i + 1]! >> 4) << 4) | (thumb[i + 2]! >> 4));
    if (colours.size < 24) return null;
    const bytes = await input.rotate().resize(192, 192, { fit: "cover", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    return bytes.length <= 75_000 ? `data:image/webp;base64,${bytes.toString("base64")}` : null;
  } catch { return null; }
}

/** Five HTML pages, ten portraits, two minutes, no authenticated or browser scraping. */
export async function scrapeContactPhotos(website: string, people: PhotoPerson[], neededIds = people.map((person) => person.id)) {
  const start = httpUrl(website.includes("://") ? website : `https://${website}`, "https://invalid.example");
  const photos: (PhotoCandidate & { data: string })[] = [];
  if (!start) return { photos, pages: 0, reason: "invalid_website" };
  const signal = AbortSignal.timeout(120_000);
  const policies = new Map<string, Promise<ReturnType<typeof robotsParser> | null>>();
  const allowed = async (url: string): Promise<boolean> => {
    const origin = new URL(url).origin;
    if (!policies.has(origin)) {
      if (policies.size >= 12) return false;
      policies.set(origin, (async () => {
        const robotUrl = `${origin}/robots.txt`;
        const result = await safeGet(robotUrl, "text/plain", 256_000, { signal, allowUrl: (hop) => sameSite(hop, robotUrl) });
        if (!result.ok) return result.status === 404 || result.status === 410 ? robotsParser(robotUrl, "") : null;
        if (/text\/html/i.test(result.contentType)) return null;
        return robotsParser(robotUrl, decode(result.body));
      })());
    }
    const policy = await policies.get(origin)!;
    return !!policy && !policy.getCrawlDelay(USER_AGENT) && policy.isAllowed(url, USER_AGENT) !== false;
  };
  const queue = [start];
  const seen = new Set<string>();
  const candidates: PhotoCandidate[] = [];
  let pages = 0;
  for (let attempt = 0; queue.length && attempt < 5 && !signal.aborted; attempt++) {
    const url = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    const result = await safeGet(url, "text/html", 1_500_000, { signal, allowUrl: async (hop) => sameSite(hop, start) && await allowed(hop) });
    if (!result.ok || !/text\/html|application\/xhtml\+xml/i.test(result.contentType) || /noimageindex|noindex|none/i.test(result.robots)) continue;
    pages++;
    let parsed: ReturnType<typeof parsePhotoPage>;
    try {
      parsed = within(READ_MS, () => parsePhotoPage(decode(result.body), result.url, people));
    } catch (error) {
      if (error instanceof TookTooLong) continue;
      throw error;
    }
    candidates.push(...parsed.candidates);
    queue.push(...parsed.links.filter((link) => !seen.has(link) && !queue.includes(link)));
  }
  for (const candidate of uniquePhotos(candidates).filter((candidate) => neededIds.includes(candidate.contactId)).slice(0, 10)) {
    if (signal.aborted) break;
    const result = await safeGet(candidate.imageUrl, "image/*", 4_000_000, { signal, allowUrl: allowed });
    if (!result.ok || !/^image\//i.test(result.contentType) || /noimageindex|noindex|none/i.test(result.robots)) continue;
    const data = await portraitData(result.body);
    if (data) photos.push({ ...candidate, data });
  }
  return { photos, pages, reason: pages ? "checked" : "unreachable_or_disallowed" };
}
