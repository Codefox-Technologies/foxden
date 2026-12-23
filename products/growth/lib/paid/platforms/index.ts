import type { AdConnectionPlatform } from "@/lib/db/schema";
import { practicePlatform } from "./practice";
import type { AdPlatform } from "./types";
import { zernioPlatform } from "./zernio";

/**
 * A direct connection to one of the four is never made: each is reached through Zernio, so no company needs a
 * platform's own approval.
 */
const ADAPTERS: Partial<Record<AdConnectionPlatform, AdPlatform>> = {
  practice: practicePlatform,
  zernio: zernioPlatform,
};

export const adapterFor = (platform: AdConnectionPlatform): AdPlatform | null => ADAPTERS[platform] ?? null;
