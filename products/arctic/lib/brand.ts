/**
 * Codefox brand tokens — documented copies of `packages/brand/tokens/core.json`
 * and `packages/brand/tokens/products.json` (@codefox/brand, the single source
 * of truth), kept in lockstep until these surfaces consume the tokens directly.
 * This file is the first of the pattern; `products/corsac/lib/email/brand.ts`
 * follows it. (An earlier version of this line credited a Pulse
 * `apps/api/src/common/brand.ts` — there is no such file: Pulse's email hexes
 * are inline in `common/mail.ts` and are pre-brand values.)
 *
 * Why copies exist at all: the share email (lib/email.ts) must inline plain hex
 * — email clients strip stylesheets — and bot/seed surfaces render outside the
 * app's CSS. Everything in-app should consume the CSS custom properties in
 * `app/globals.css` instead of importing this module.
 *
 * Never add a colour here that does not exist as a token in the brand package.
 */
import { PRODUCT_ART } from "@brand/react/product-art.data";
import { withBasePath } from "@codefox/shared/http/base-path";

export const BRAND = {
  /**
   * Product identity — tokens/products.json, id "recall". The code id stays
   * `recall` (env vars, routes, registry keys); only user-visible strings say
   * Arctic.
   */
  product: {
    name: "Arctic", // products.json[recall].displayName
    family: "den", // products.json[recall].family — species accent on the shared den chassis
    /**
     * products.json[recall].descriptor — lockup metadata register only. Never
     * part of the name: not in the byline, the anchor, tab titles, or legal
     * strings.
     */
    descriptor: "Meet",
  },

  /**
   * core.json families.machine — parent-brand values. On Arctic surfaces the
   * parent orange appears ONLY as the byline's "Codefox" (law 01).
   */
  machine: {
    ink: "#050505", // --brand-machine-ink — the email's outer wrapper ground
    foreground: "#FAFAFA", // --brand-machine-foreground
    accent: "#E9843A", // --brand-machine-accent — THE Codefox orange; byline device only
  },

  /** core.json families.den — the shared den paper chassis. */
  den: {
    groundLight: "#FAF8F5", // --brand-den-ground-light
    groundDark: "#15130E", // --brand-den-ground-dark
    surfaceLight: "#FFFFFF", // --brand-den-surface-light
    surfaceDark: "#1E1B14", // --brand-den-surface-dark
    inkLight: "#221F1A", // --brand-den-ink-light
    inkDark: "#F3EEE2", // --brand-den-ink-dark
    borderLight: "#E6E1D8", // --brand-den-border-light
    borderDark: "#2C2721", // --brand-den-border-dark
  },

  /** products.json[recall].accent — the arctic-fox species accents. */
  accent: {
    light: "#3E7A99", // accent.light — fills/interactive on light grounds (white text on it is 4.72:1 — AA)
    dark: "#7FB9D8", // accent.dark — accent AND accent-coloured text on dark grounds (8.69:1 on the dark ground)
    ink: "#2F5C73", // accent.ink — accent-coloured TEXT on light grounds (the 4.5:1 text gate; small text never uses accent.light)
  },

  /** core.json semantic — fleet-wide status colours. Danger doubles as recording-red. */
  semantic: {
    success: "#2F7B68", // semantic.success
    danger: "#C0362C", // semantic.danger
  },

  /**
   * The locked inline-byline device — "by Codefox" (brand.md attribution
   * canon; rendered by packages/brand/scripts/build-styleguide.mjs `.byline`
   * rules). "Codefox" is Sora 600 in the parent orange — the ONE baselined
   * exception to the orange-text gate, even on light grounds (2.5:1, accepted
   * in the brand package's tests/design.test.mjs). Never restyle it into the
   * Arctic accent, and never stack it with the anchor wordmark in one view.
   */
  byline: {
    text: "by Codefox",
    codefox: "#E9843A", // = machine.accent — styleguide `.byline b{color:var(--brand-machine-accent)}`
    byLight: "#726D67", // "by" on light grounds — styleguide `.byline{color:#726D67}`
    byDark: "#9C9186", // "by" on dark/ink grounds — styleguide `.anchor-foot .byline,.mini-ink .byline{color:#9C9186}`
  },
} as const;

/** Blend two token hexes (0..1 toward `to`) — derived greys stay traceable. */
export function mixHex(from: string, to: string, amount: number): string {
  const f = from.match(/\w\w/g)!.map((c) => parseInt(c, 16));
  const t = to.match(/\w\w/g)!.map((c) => parseInt(c, 16));
  return `#${f
    .map((c, i) =>
      Math.round(c + (t[i] - c) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/* ------------------------------------------------------------------ *
 * Configurable identity (white-label)
 *
 * Everything user-visible that says "Arctic" resolves through here, so a
 * client deployment can rename the product, the bot in the call, and the
 * attribution without a fork. Defaults are the Codefox Arctic identity, so
 * an install that sets nothing is unchanged.
 *
 * Runtime env, not NEXT_PUBLIC_*: the deploy compose pulls a prebuilt image
 * (docker-compose.yml), so anything inlined at build time would be
 * frozen to whatever the release build saw. Server code calls `brand()`;
 * client components read the same object from `useBrand()` (the root layout
 * hands it to the provider).
 * ------------------------------------------------------------------ */

export interface BrandIdentity {
  /** Product name in copy, tab titles and the wordmark. */
  name: string;
  /** Lockup-only descriptor. Never part of the name. */
  descriptor: string;
  /** Display name the notetaker joins calls with. */
  botName: string;
  /** In-meeting chat trigger word: "@<handle> …" / "hey <handle> …". */
  handle: string;
  /** Attribution device. Empty string hides it entirely. */
  byline: string;
  /** Square mark (favicon + tight chrome). */
  mark: string;
  /** Full lockup, per theme. Null when this install has no lockup art. */
  lockupLight: string | null;
  lockupDark: string | null;
  /**
   * What to call the viewer's organization in copy ("Everyone at …"). Set by
   * `orgBrand` from the org row; absent for the pre-sign-in shell.
   */
  orgName?: string;
  /**
   * What the in-meeting helper is called on screen ("Firm agent"). Absent
   * unless the install sets `ASSISTANT_NAME` (lib/assistant.ts); absent means
   * every surface keeps its own wording.
   */
  assistantName?: string;
  /**
   * Where the meeting's Ask hands questions instead of answering them in the
   * app. Absent unless the install sets `ASSISTANT_CHAT_URL`.
   */
  assistantChatUrl?: string;
}

const DEFAULT_IDENTITY: BrandIdentity = {
  name: BRAND.product.name,
  descriptor: BRAND.product.descriptor,
  botName: `${BRAND.product.name} Notetaker`,
  handle: "arctic",
  byline: BRAND.byline.text,
  // The mark stays a public file (the favicon, the notetaker's identity and the
  // update banner's own-mark convention all read it by path); the lockups are
  // the suite's generated art (packages/brand/react/product-art.data.ts), so
  // Arctic keeps no copy of them. Under a base path (the playground's /meet) the
  // file is served there, so the path carries it; the same string without one.
  mark: withBasePath("/brand/arctic.svg"),
  lockupLight: PRODUCT_ART.recall.lockupLight,
  lockupDark: PRODUCT_ART.recall.lockupDark,
};

/**
 * Pure resolver so it can be tested without touching the process env.
 *
 * The shipped lockup SVGs have "ARCTIC MEET" baked into their paths, so a
 * rename that brings no lockup art of its own drops to null — chrome then
 * renders the mark plus live text instead of the wrong word.
 */
export function resolveBrand(env: Record<string, string | undefined>): BrandIdentity {
  const read = (key: string) => {
    const value = env[key]?.trim();
    return value ? value : undefined;
  };
  // Asset URLs are rendered into src/href. Accept an app-relative path or an
  // https origin and nothing else — a typo'd or hostile scheme falls back to
  // the shipped asset rather than pointing the whole fleet at it.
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
    // "none" hides attribution entirely. An empty value can't mean that: the
    // shipped .env.example lists every key blank, and a copied-and-unedited
    // dev env would silently drop the byline.
    byline: read("BRAND_BYLINE") === "none" ? "" : (read("BRAND_BYLINE") ?? DEFAULT_IDENTITY.byline),
    mark: readUrl("BRAND_MARK_URL") ?? DEFAULT_IDENTITY.mark,
    lockupLight: lockupLight ?? (renamed ? null : DEFAULT_IDENTITY.lockupLight),
    lockupDark: lockupDark ?? lockupLight ?? (renamed ? null : DEFAULT_IDENTITY.lockupDark),
  };
}

/** The identity this process is running as. Server-side; see `useBrand()` for client. */
export function brand(): BrandIdentity {
  return resolveBrand(typeof process === "undefined" ? {} : process.env);
}

export { DEFAULT_IDENTITY as DEFAULT_BRAND };

/**
 * Split an attribution string into its "by " prefix and the attributed name.
 *
 * The parent orange (`BRAND.byline.codefox`) is a CLOSED allowlist — it is the
 * one baselined exception to the orange-text gate, reviewed for the literal
 * word "Codefox" at 2.5:1 and enforced by the brand package's design tests.
 * Arbitrary operator text may NOT borrow it, so `orange` is true only for the
 * shipped byline; every other value renders in the surface's own ink token.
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
