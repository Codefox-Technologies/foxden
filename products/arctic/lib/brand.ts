/**
 * Copies of `packages/brand/tokens/core.json` and `products.json`: keep them in step, and never add a colour
 * that is not a token there.
 */
import { PRODUCT_ART } from "@brand/react/product-art.data";
import { withBasePath } from "@codefox/shared/http/base-path";

export const BRAND = {
  /** The id stays `recall`; only words people read say Arctic. */
  product: {
    name: "Arctic", // products.json[recall].displayName
    family: "den", // products.json[recall].family
    /** For the lockup only, never part of the name. */
    descriptor: "Meet",
  },

  /**
   * The orange "Codefox" is the one allowed exception to the orange-text rule. Never recolour it, and never show
   * it beside the anchor wordmark.
   */
  byline: {
    text: "by Codefox",
    codefox: "#E9843A", // = machine.accent, the styleguide's `.byline b{color:var(--brand-machine-accent)}`
  },
} as const;

/*
 * Runtime env, not NEXT_PUBLIC_*: the image is prebuilt, so anything inlined at build time would be frozen.
 * Server code calls `brand()`, client components `useBrand()`.
 */

export interface BrandIdentity {
  name: string;
  /** Never part of the name. */
  descriptor: string;
  botName: string;
  /** "@<handle> …" or "hey <handle> …". */
  handle: string;
  /** Empty hides it. */
  byline: string;
  mark: string;
  /** Null when this install has no lockup art. */
  lockupLight: string | null;
  lockupDark: string | null;
  /** Absent before sign-in. */
  orgName?: string;
  /** Absent unless the install sets `ASSISTANT_NAME`: every surface then keeps its own wording. */
  assistantName?: string;
  /** Absent unless the install sets `ASSISTANT_CHAT_URL`: the meeting's Ask then hands questions to that chat. */
  assistantChatUrl?: string;
}

const DEFAULT_IDENTITY: BrandIdentity = {
  name: BRAND.product.name,
  descriptor: BRAND.product.descriptor,
  botName: `${BRAND.product.name} Notetaker`,
  handle: "arctic",
  byline: BRAND.byline.text,
  // The mark stays a public file, because the favicon and the notetaker read it by path; the lockups are the
  // suite's generated art.
  mark: withBasePath("/brand/arctic.svg"),
  lockupLight: PRODUCT_ART.recall.lockupLight,
  lockupDark: PRODUCT_ART.recall.lockupDark,
};

/**
 * The shipped lockups have "ARCTIC MEET" in their paths, so a rename without its own art gets null and live
 * text.
 */
function resolveBrand(env: Record<string, string | undefined>): BrandIdentity {
  const read = (key: string) => {
    const value = env[key]?.trim();
    return value ? value : undefined;
  };
  // Rendered into src and href: only an app-relative path or an https origin is accepted, anything else falls
  // back to the shipped asset.
  const readUrl = (key: string) => {
    const value = read(key);
    if (!value) return undefined;
    return /^\/[^/\\]/.test(value) || /^https:\/\//i.test(value) ? value : undefined;
  };
  const name = read("BRAND_NAME") ?? DEFAULT_IDENTITY.name;
  const renamed = name !== DEFAULT_IDENTITY.name;
  const lockupLight = readUrl("BRAND_LOCKUP_LIGHT_URL");
  const lockupDark = readUrl("BRAND_LOCKUP_DARK_URL");
  return {
    name,
    descriptor: read("BRAND_DESCRIPTOR") ?? (renamed ? "" : DEFAULT_IDENTITY.descriptor),
    botName: read("BOT_NAME") ?? `${name} Notetaker`,
    handle: (read("BRAND_HANDLE") ?? name).toLowerCase().replace(/\s+/g, ""),
    // "none" hides it. Empty cannot mean that: .env.example lists every key blank.
    byline: read("BRAND_BYLINE") === "none" ? "" : (read("BRAND_BYLINE") ?? DEFAULT_IDENTITY.byline),
    mark: readUrl("BRAND_MARK_URL") ?? DEFAULT_IDENTITY.mark,
    lockupLight: lockupLight ?? (renamed ? null : DEFAULT_IDENTITY.lockupLight),
    lockupDark: lockupDark ?? lockupLight ?? (renamed ? null : DEFAULT_IDENTITY.lockupDark),
  };
}

export function brand(): BrandIdentity {
  return resolveBrand(typeof process === "undefined" ? {} : process.env);
}

export { DEFAULT_IDENTITY as DEFAULT_BRAND };

/**
 * `orange` is true only for the shipped "Codefox", the one reviewed exception. Text an operator wrote never
 * borrows it.
 */
export function splitByline(byline: string): {
  prefix: string;
  attributed: string;
  orange: boolean;
} {
  const match = /^(by\s+)(.*)$/i.exec(byline);
  const attributed = match ? match[2] : byline;
  return { prefix: match ? match[1] : "", attributed, orange: attributed === "Codefox" };
}
