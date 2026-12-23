import { z } from "zod";
import { openSourceSecrets } from "./box";
import { NETWORKS, REVIEW_SETUP, SOCIAL_SETUP } from "./data-options";

const listings = {
  trustpilot: /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i,
  g2: /^[a-z0-9][a-z0-9-]{0,119}$/,
  google: /^[A-Za-z0-9_-]{10,250}$/,
  play: /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/,
  apple: /^\d{1,20}$/,
};
export type Site = keyof typeof listings;
export type Search = keyof typeof NETWORKS;
const network = z.custom<Search>(v => typeof v === "string" && Object.hasOwn(NETWORKS, v));
const target = z.object({
  site: z.custom<Site>(v => typeof v === "string" && Object.hasOwn(listings, v)),
  id: z.string().max(255),
}).refine(t => listings[t.site]?.test(t.id));
const common = { key: z.string().regex(/^[!-~]{1,1024}$/), storageAllowed: z.literal(true) };
const social = z.object({ ...common, provider: z.enum(["socialcrawl", "scrapecreators"]), networks: z.array(network).min(1).max(Object.keys(NETWORKS).length) });
const reviews = z.object({ ...common, provider: z.literal("socialcrawl"), listings: z.array(target).min(1).max(10) });
export type DataAccess = z.infer<typeof social> | z.infer<typeof reviews>;
export type DataSource = "social_search" | "external_reviews";
export function isDataSource(id: string): id is DataSource {
  return id === "social_search" || id === "external_reviews";
}
export function dataAccess(id: DataSource, box: string | null): DataAccess | null {
  const parsed = (id === "social_search" ? social : reviews).safeParse(openSourceSecrets(id, box));
  return parsed.success ? parsed.data : null;
}

type Options = { provider: string; storageAllowed: boolean; networks?: string[]; listings?: string };
export function dataSettings(id: DataSource, key: string, input?: Options) {
  if (!input?.storageAllowed) return { error: "Confirm the provider and platform terms, costs and permission to store result links." };
  const { provider, storageAllowed } = input;
  if (id === "social_search") {
    const parsed = social.safeParse({ key, provider, storageAllowed, networks: [...new Set(input.networks)] });
    return parsed.success ? parsed.data : { error: SOCIAL_SETUP };
  }
  const lines = (input.listings ?? "").trim().split(/\r?\n/).map(s => s.trim().replace(/\s+/g, " ")).filter(Boolean);
  const listings = [...new Set(lines)].map(line => {
    const [site, ...parts] = line.split(" ");
    return { site, id: parts.join(" ") };
  });
  const parsed = reviews.safeParse({ key, provider, storageAllowed, listings });
  return parsed.success ? parsed.data : { error: REVIEW_SETUP + " Use one site and listing ID per line, for example trustpilot example.com." };
}
