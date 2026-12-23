import { DEN, PRODUCT_ACCENTS } from "@codefox/shared/email/brand-tokens.ts";
import { escapeHtml } from "@codefox/shared/email/html.ts";
import { mixHex } from "@codefox/shared/email/shell.ts";
import { isSafeHref, OWN_IMAGE, type InlineNode, type ListNode, type Paragraph, type PlainInline } from "@/lib/design/document";
import { paletteFor } from "@/lib/design/palette";
import type { CaptchaProvider, PublicCaptcha } from "@/lib/forms/captcha-public";
import { PRACTICE_PAMPAS_BLOCK_COPY, PUBLIC_FORM_COPY } from "@/lib/forms/words";
import type { PampasSurveyQuestion } from "@codefox/shared/contracts/pampas-growth.ts";
import type { GuideView } from "@/lib/guides/views";
import { GUIDE_COPY, GUIDE_REQUEST_COPY } from "@/lib/guides/words";
import { isPageHref, withSlots, type AnyPageBlock, type FormBlock, type GuideBlock, type HeroBlock, type PageBlock, type PageDocument, type PampasBlock } from "./document";
import { formShowAddress } from "@/lib/forms/show-url";
import { FRAME_SCRIPT, FRAME_SCRIPT_HASH, GUIDE_SCRIPT, GUIDE_SCRIPT_HASH } from "./form-script";
import { sha256Base64 } from "./sha256";
import { bookingHtml } from "./booking-block";
import { chosenHref } from "@/lib/languages/pick";
import { cardPadding, READER_CARD } from "@/lib/public/reader-card";

/**
 * One HTML string, not a Next page: the app's own layout stamps Growth's head, fonts and icons on every page, and a
 * company's page must wear nothing of ours. The Content-Security-Policy names the page's one `<style>` and its
 * scripts by their hashes. Classes only (`gp-*`), never a `style=""` attribute, so the style's hash covers all of it.
 * No web font. Every word from a person is escaped where it lands; every link and picture address is checked again
 * here; every class and attribute value that comes from the document is looked up from a fixed list, never written
 * through. Client-safe.
 */

export interface FormView {
  id: string;
  key: string;
  title: string;
  /** `closed` while it is switched off, not made on Pampas yet, or cannot confirm by email. */
  state: "open" | "closed" | "archived";
}

export type { GuideView };

export interface PageContext {
  name: string;
  company: { name: string; address: string | null; logoUrl?: string | null };
  /** The company's colour as Foxden Admin holds it, or null. */
  companyAccent: string | null;
  baseUrl: string;
  address: string;
  pageId: string;
  postId?: string;
  forms: Readonly<Record<string, FormView>>;
  /** Left out, a guide block draws nothing (a placeholder in a draft). */
  guides?: Readonly<Record<string, GuideView>>;
  stamps?: Readonly<Record<string, { started: string; honeypot: string }>>;
  captcha?: PublicCaptcha | null;
  pampasOrigin: string | null;
  /** Its block draws one in place of a frame. */
  practicePampas?: Readonly<Record<string, PracticePampasFormView>> | null;
  variant?: string | null;
  /** What a sign-up form's frame passes on (ad click ids, campaign tags, address fields, an email link's handle). */
  query?: string;
  guide?: string | null;
  /** Their size, so a phone keeps their room while they load. */
  images?: Readonly<Record<string, { width: number; height: number }>>;
  testimonials?: Readonly<Record<string, { words: string; name: string; detail: string }>>;
  /** In the editor only. */
  wallGaps?: Readonly<Record<string, string>>;
  tracking?: { script: string; style?: string } | null;
  /** Left out or empty, a menu block draws nothing (a stand-in in the editor). */
  menu?: ReadonlyArray<{ label: string; href: string; current: boolean }> | null;
  /**
   * Two or more: the head names each as an alternate (and the base as `x-default`), and a languages block draws them.
   * Left out, or one, and neither is drawn.
   */
  languages?: ReadonlyArray<{ code: string; name: string; href: string; current: boolean; base: boolean }>;
}

export interface RenderOptions {
  draft?: boolean;
  /** The editor's previews: a guide's request posts nothing, and a form (a sign-up form or a Pampas form) is a placeholder. */
  preview?: boolean;
  /** No script at all: the editor's framed previews, where none may run. */
  noScript?: boolean;
}

export interface RenderedPage {
  html: string;
  hashes: { style: string; script: string | null; guideScript?: string | null; tracking?: string | null };
}

export const PAGE_TYPE = {
  body: 17,
  h1: [32, 46],
  h2: [26, 34],
  hero: [42, 76],
  heroText: [19, 22],
  quote: 24,
  small: 15,
  label: 15,
} as const;

export const PAGE_WIDTHS = { standard: 720, wide: 1080 } as const;

/** System fonts only: a page fetches no font, from us or anyone. */
export const PAGE_FONTS = {
  sans: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",
  serif: "'Iowan Old Style','Palatino Linotype',Palatino,Georgia,'Times New Roman',serif",
} as const;

const BREAK = { page: 720, canvas: 520 } as const;

const CAPTCHA_ORIGINS: Record<CaptchaProvider, { script: string[]; frame: string[]; style: string[]; connect: string[] }> = {
  turnstile: { script: ["https://challenges.cloudflare.com"], frame: ["https://challenges.cloudflare.com"], style: [], connect: [] },
  hcaptcha: { script: ["https://hcaptcha.com", "https://*.hcaptcha.com"], frame: ["https://hcaptcha.com", "https://*.hcaptcha.com"], style: ["https://hcaptcha.com", "https://*.hcaptcha.com"], connect: ["https://hcaptcha.com", "https://*.hcaptcha.com"] },
};

const rgba = (hex: string, alpha: number) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${alpha})`;

/** Every one a measured token or a mix of them. */
export function pageColours(settings: Pick<PageDocument["settings"], "accent" | "background">, companyAccent: string | null) {
  const p = paletteFor(settings, companyAccent);
  return {
    ground: p.light.ground,
    surface: DEN.surface,
    ink: DEN.ink,
    muted: DEN.muted,
    line: DEN.border,
    link: p.light.link,
    accent: p.accent,
    onAccent: p.onAccent,
    tint: mixHex(p.accent, DEN.surface, 0.88),
    wash: mixHex(p.accent, DEN.surface, 0.94),
    fieldLine: mixHex(DEN.ink, DEN.surface, 0.55),
    error: PRODUCT_ACCENTS.pampas.ink,
    focus: DEN.ink,
    onShade: DEN.surface,
    shadeTop: rgba(DEN.ink, 0.2),
    shadeBottom: rgba(DEN.ink, 0.72),
    shadow: rgba(DEN.ink, 0.06),
  };
}

type Rule = readonly [selector: string, body: string];

const [B, H1, H2, HERO, HERO_TEXT] = [PAGE_TYPE.body, PAGE_TYPE.h1, PAGE_TYPE.h2, PAGE_TYPE.hero, PAGE_TYPE.heroText];

const BASE: readonly Rule[] = [
  ["*,*::before,*::after", "box-sizing:border-box"],
  ["body", `margin:0;background:var(--gp-ground);color:var(--gp-ink);font-family:var(--gp-font);font-size:${B}px;line-height:1.6;-webkit-text-size-adjust:100%;text-size-adjust:100%;overflow-wrap:break-word`],
  ["[hidden]", "display:none!important"],
  ["a", "color:var(--gp-link);text-decoration:underline;text-underline-offset:.15em"],
  ["a:focus-visible,button:focus-visible,input:focus-visible,iframe:focus-visible,[tabindex]:focus-visible", "outline:3px solid var(--gp-focus);outline-offset:3px"],
  ["img", "max-width:100%"],
  [".gp-wrap", "width:100%;max-width:calc(var(--gp-width) + 40px);margin:0 auto;padding:0 20px"],
  [".gp-header .gp-wrap,.gp-hero .gp-wrap,.gp-footer .gp-wrap,.gp-langs .gp-wrap,.gp-wrap:has(>.gp-cols,>.gp-langs)", "max-width:calc(var(--gp-stage) + 40px)"],
  [".gp-header", "padding:18px 0"],
  [".gp-header .gp-wrap", "display:flex;align-items:center;min-height:44px"],
  [".gp-logo", "display:block;height:36px;width:auto;max-width:200px"],
  [".gp-company", "margin:0;font-size:19px;font-weight:700;line-height:1.3;letter-spacing:-.01em"],
  [".gp-main", "display:flex;flex-direction:column;gap:36px;padding:8px 0 72px"],
  [".gp-main>.gp-hero:first-child", "margin-top:-8px"],
  [".gp-main>.gp-head+*", "margin-top:-20px"],
  [".gp-prose", "max-width:40em"],
  [".gp-center", "text-align:center"],
  [".gp-quote.gp-prose", "max-width:none"],
  [".gp-center.gp-prose", "margin-left:auto;margin-right:auto"],
  [".gp-h1", `margin:0;font-size:${H1[0]}px;line-height:1.1;font-weight:800;letter-spacing:-.025em;text-wrap:balance`],
  [".gp-h2", `margin:0;font-size:${H2[0]}px;line-height:1.15;font-weight:780;letter-spacing:-.02em;text-wrap:balance`],
  [".gp-text p", "margin:0 0 .85em"],
  [".gp-text ul,.gp-text ol", "margin:0 0 .85em;padding-left:1.4em"],
  [".gp-text li", "margin:.3em 0"],
  [".gp-text li>p", "margin:0"],
  [".gp-text>:last-child", "margin-bottom:0"],
  [".gp-figure", "margin:0"],
  [".gp-figure img", "display:block;width:100%;height:auto;border-radius:16px"],
  [".gp-figure a", "display:block"],
  [".gp-w75,.gp-w50", "max-width:100%"],
  [".gp-w33", "max-width:60%"],
  [".gp-mid", "margin-left:auto;margin-right:auto"],
  [".gp-actions", "display:flex"],
  [".gp-actions.gp-center", "justify-content:center"],
  [".gp-actions.gp-right", "justify-content:flex-end"],
  [
    ".gp-button",
    `display:flex;width:100%;align-items:center;justify-content:center;min-height:48px;padding:12px 28px;border:0;border-radius:999px;background:var(--gp-accent);color:var(--gp-on-accent);font:inherit;font-size:${B}px;font-weight:700;line-height:1.25;text-align:center;text-decoration:none;cursor:pointer`,
  ],
  [".gp-button:hover", "filter:brightness(1.08)"],
  [".gp-button:active", "transform:scale(.98)"],
  [".gp-button[disabled]", "opacity:.7;cursor:progress"],
  [".gp-quote", "margin:0;padding:30px 26px;border-radius:20px;background:var(--gp-tint)"],
  [".gp-quote blockquote", `margin:0;font-size:${PAGE_TYPE.quote}px;line-height:1.28;font-weight:720;letter-spacing:-.02em;text-wrap:balance`],
  [".gp-quote figcaption", `margin-top:14px;font-size:${PAGE_TYPE.small}px;color:var(--gp-muted)`],
  [".gp-wall", "display:flex;flex-direction:column;gap:18px"],
  [".gp-wall-grid", "display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:16px;margin:0;padding:0;list-style:none"],
  [".gp-wall-list", "display:grid;grid-template-columns:1fr;gap:16px;margin:0;padding:0;list-style:none"],
  [".gp-wall-grid>li,.gp-wall-list>li", "display:flex"],
  [".gp-wall-item", "flex:1;margin:0;padding:22px 22px 20px;border-radius:16px;background:var(--gp-tint);display:flex;flex-direction:column;justify-content:space-between;gap:14px"],
  [".gp-wall-item blockquote", `margin:0;font-size:${B}px;line-height:1.5`],
  [".gp-wall-item figcaption", `font-size:${PAGE_TYPE.small}px;color:var(--gp-muted)`],
  [".gp-wall-item figcaption strong", "color:var(--gp-ink);font-weight:700"],
  [".gp-wall-gap", "border:1px dashed var(--gp-line);background:transparent;color:var(--gp-muted)"],
  [".gp-rule", "height:0;margin:0;border:0;border-top:1px solid var(--gp-line)"],
  [".gp-langs ul", "display:flex;flex-wrap:wrap;gap:4px 18px;margin:0;padding:0;list-style:none"],
  [".gp-langs a", `font-size:${PAGE_TYPE.small}px;color:var(--gp-muted);text-underline-offset:3px`],
  [".gp-lang-current", `font-size:${PAGE_TYPE.small}px;font-weight:700;color:var(--gp-ink)`],
  [".gp-space-small", "height:0"],
  [".gp-space-medium", "height:24px"],
  [".gp-space-large", "height:64px"],
  [".gp-cols", "display:grid;gap:32px"],
  [".gp-col", "display:flex;flex-direction:column;gap:14px;min-width:0"],
  [".gp-col .gp-figure img", "aspect-ratio:4/3;object-fit:cover;border-radius:16px"],
  [".gp-col .gp-h1", "font-size:24px"],
  [".gp-col .gp-h2", "font-size:21px;font-weight:750;letter-spacing:-.018em"],
  [".gp-hero", "padding:40px 0 44px"],
  [".gp-hero:not(.gp-band-plain)", "margin-left:10px;margin-right:10px;border-radius:20px"],
  [".gp-band-accent", "background:var(--gp-accent);color:var(--gp-on-accent)"],
  [".gp-band-accent a:not(.gp-button)", "color:inherit"],
  [".gp-band-accent .gp-button", "background:var(--gp-on-accent);color:var(--gp-accent)"],
  [".gp-band-tint", "background:var(--gp-tint)"],
  [".gp-band-plain", "padding:16px 0 8px"],
  [".gp-hero-inner", "display:grid;gap:28px;align-items:center"],
  [".gp-hero-words", "display:flex;flex-direction:column;gap:18px;max-width:40em"],
  [".gp-hero-title", `margin:0;font-size:${HERO[0]}px;line-height:.98;font-weight:800;letter-spacing:-.038em;text-wrap:balance`],
  [".gp-hero-text", `margin:0;max-width:32em;text-wrap:pretty;font-size:${HERO_TEXT[0]}px;line-height:1.55`],
  [".gp-hero-action", "margin-top:10px"],
  [".gp-hero-media img", "display:block;width:100%;height:auto;aspect-ratio:4/3;object-fit:cover;border-radius:16px"],
  [".gp-hero-below .gp-hero-words", "margin:0 auto;text-align:center;align-items:center"],
  [".gp-hero-below .gp-hero-action", "align-self:stretch;display:flex;justify-content:center"],
  [".gp-hero-behind", "position:relative;overflow:hidden;display:flex;align-items:flex-end;min-height:440px;padding:96px 0 32px;color:var(--gp-on-shade)"],
  [".gp-hero-behind .gp-hero-bg", "position:absolute;top:0;left:0;width:100%;height:100%;max-width:none;object-fit:cover"],
  [".gp-hero-behind .gp-hero-shade", "position:absolute;top:0;right:0;bottom:0;left:0;background:var(--gp-shade-bottom)"],
  [".gp-hero-behind .gp-hero-inner", "position:relative;width:100%"],
  [".gp-hero-behind .gp-button", "background:var(--gp-accent);color:var(--gp-on-accent)"],
  [".gp-hero-behind a:not(.gp-button)", "color:inherit"],
  [".gp-form-card", "padding:24px 20px;border:1px solid var(--gp-line);border-radius:20px;background:var(--gp-surface);box-shadow:0 1px 2px var(--gp-shadow),0 14px 32px -20px var(--gp-shade-top)"],
  [".gp-form-head", "margin:0 0 18px"],
  [".gp-form-intro", "margin:8px 0 0;color:var(--gp-muted)"],
  [".gp-fields", "display:flex;flex-direction:column;gap:18px"],
  [".gp-field", "display:flex;flex-direction:column;gap:6px;min-width:0"],
  [".gp-pair", "display:grid;gap:18px"],
  [".gp-label", `font-size:${PAGE_TYPE.label}px;font-weight:650;line-height:1.3`],
  [".gp-optional", "font-weight:400;color:var(--gp-muted)"],
  [
    ".gp-input",
    `width:100%;min-height:50px;margin:0;padding:12px 14px;border:1px solid var(--gp-field-line);border-radius:11px;background:var(--gp-surface);color:var(--gp-ink);font:inherit;font-size:${B}px;line-height:1.3`,
  ],
  [".gp-input:focus", "border-color:var(--gp-ink);caret-color:var(--gp-accent)"],
  [".gp-input[aria-invalid=true]", "border-color:var(--gp-error)"],
  [".gp-topics", "display:flex;flex-direction:column;gap:2px;margin:0;padding:0;border:0;min-width:0"],
  [".gp-topics legend", "margin:0 0 6px;padding:0"],
  [".gp-check", "display:flex;gap:12px;align-items:flex-start;min-height:44px;padding:6px 0;font-size:16px;line-height:1.45;cursor:pointer"],
  [".gp-check input", "flex:none;width:22px;height:22px;margin:1px 0 0;accent-color:var(--gp-accent)"],
  [".gp-check-about", `display:block;color:var(--gp-muted);font-size:${PAGE_TYPE.small}px`],
  [".gp-consent", "padding:10px 14px;border-radius:9px;background:var(--gp-wash)"],
  [".gp-error", `margin:0;color:var(--gp-error);font-size:${PAGE_TYPE.small}px;font-weight:600`],
  [".gp-note", `margin:0;padding:12px 14px;border-radius:9px;background:var(--gp-wash);font-size:${PAGE_TYPE.small}px`],
  [".gp-trap", "position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden"],
  [".gp-answer", "outline:none"],
  [".gp-answer h3", `margin:0 0 8px;font-size:${H2[0]}px;line-height:1.3`],
  [".gp-answer p", "margin:0 0 8px"],
  [".gp-answer>:last-child", "margin-bottom:0"],
  [".gp-fine", `margin:2px 0 0;font-size:14px;line-height:1.5;color:var(--gp-muted)`],
  [".gp-frame", "display:block;width:100%;border:0;border-radius:12px;background:var(--gp-surface)"],
  [".gp-frame-560", "height:560px"],
  [".gp-frame-720", "height:720px"],
  [".gp-frame-960", "height:960px"],
  [
    ".gp-placeholder",
    `display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;min-height:140px;padding:24px;border:1px dashed var(--gp-field-line);border-radius:12px;color:var(--gp-muted);text-align:center;font-size:${PAGE_TYPE.small}px`,
  ],
  [".gp-placeholder strong", "color:var(--gp-ink)"],
  [".gp-footer", `margin-top:8px;padding:44px 0 56px;background:var(--gp-ink);color:var(--gp-on-shade);font-size:${PAGE_TYPE.small}px;line-height:1.55`],
  [".gp-footer .gp-wrap", "display:flex;flex-direction:column;gap:12px"],
  [".gp-footer a:focus-visible", "outline-color:currentColor"],
  [".gp-footer p", "margin:0"],
  [".gp-footer-name", "font-size:24px;line-height:1.2;font-weight:780;letter-spacing:-.02em"],
  [".gp-footer a", "color:inherit"],
  [".gp-notice", "padding-top:48px;padding-bottom:80px"],
  [".gp-notice p", "margin:12px 0 0;color:var(--gp-muted)"],
  [".gp-notice-form", "max-width:26em;margin-top:28px"],
  [".gp-notice .gp-error", "color:var(--gp-error)"],
];

const fluid = ([least, most]: readonly [number, number], at: number, unit: "vw" | "cqi") => `font-size:clamp(${least}px,${((most / at) * 100).toFixed(2)}${unit},${most}px)`;

const wide = (unit: "vw" | "cqi"): readonly Rule[] => [
  [".gp-hero-title", fluid(HERO, unit === "vw" ? 1100 : 860, unit)],
  [".gp-hero-text", fluid(HERO_TEXT, unit === "vw" ? 1100 : 860, unit)],
  [".gp-h1", fluid(H1, unit === "vw" ? 1100 : 860, unit)],
  [".gp-wrap", "max-width:calc(var(--gp-width) + 64px);padding:0 32px"],
  [".gp-header .gp-wrap,.gp-hero .gp-wrap,.gp-footer .gp-wrap,.gp-langs .gp-wrap,.gp-wrap:has(>.gp-cols,>.gp-langs)", "max-width:calc(var(--gp-stage) + 64px)"],
  [".gp-header", "padding:24px 0"],
  [".gp-main", "gap:52px;padding-bottom:112px"],
  [".gp-h2", `font-size:${H2[1]}px`],
  [".gp-w75", "max-width:75%"],
  [".gp-w50", "max-width:50%"],
  [".gp-w33", "max-width:33%"],
  [".gp-button", "display:inline-flex;width:auto"],
  [".gp-cols", "gap:36px"],
  [".gp-cols-2", "grid-template-columns:repeat(2,minmax(0,1fr))"],
  [".gp-cols-3", "grid-template-columns:repeat(3,minmax(0,1fr))"],
  [".gp-col .gp-h1", "font-size:26px"],
  [".gp-col .gp-h2", "font-size:24px"],
  [".gp-hero", "padding:88px 0 92px"],
  [".gp-hero:not(.gp-band-plain)", "margin-left:16px;margin-right:16px;border-radius:28px"],
  [".gp-quote", "padding:52px 56px"],
  [".gp-quote blockquote", "font-size:32px;line-height:1.2"],
  [".gp-band-plain", "padding:24px 0 8px"],
  [".gp-hero-beside .gp-hero-inner", "grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:64px"],
  [".gp-hero-solo .gp-hero-inner", "grid-template-columns:minmax(0,1fr)"],
  [".gp-hero-below .gp-hero-action", "align-self:auto"],
  [".gp-hero-behind", "min-height:min(620px,82vh);padding:160px 0 64px"],
  [".gp-form-card", "padding:36px"],
  [".gp-pair", "grid-template-columns:repeat(2,minmax(0,1fr))"],
];

/**
 * Written into a page's style only when one of its pictures has a caption, so a page without one keeps the very style
 * (and policy hash) it had.
 */
const CAPTION: readonly Rule[] = [
  [".gp-caption", `margin:10px 0 0;font-size:${PAGE_TYPE.small}px;line-height:1.5;color:var(--gp-muted)`],
  [".gp-mid .gp-caption", "text-align:center"],
];
const hasCaption = (doc: Pick<PageDocument, "blocks">): boolean =>
  doc.blocks.some((b) => (b.type === "image" && Boolean(b.caption)) || (b.type === "columns" && b.columns.some((c) => c.blocks.some((x) => x.type === "image" && Boolean(x.caption)))));

const GUIDE: readonly Rule[] = [
  [".gp-guide-cover", "margin:-24px -20px 20px;overflow:hidden;border-radius:19px 19px 0 0"],
  [".gp-guide-plain .gp-guide-cover", "margin:0 0 20px;border-radius:12px"],
  [".gp-guide-cover img", "display:block;width:100%;height:auto;aspect-ratio:16/9;object-fit:cover"],
  [".gp-guide-way", `margin:0;font-size:${PAGE_TYPE.small}px;font-weight:600`],
  [".gp-guide-get", "margin-top:16px"],
];
const GUIDE_WIDE: readonly Rule[] = [[".gp-guide-cover", "margin:-36px -36px 28px"], [".gp-guide-plain .gp-guide-cover", "margin:0 0 24px"]];
const hasGuide = (doc: Pick<PageDocument, "blocks">): boolean => doc.blocks.some((b) => b.type === "guide");

const MENU: readonly Rule[] = [
  [".gp-menu", "position:relative"],
  [".gp-menu ul", "display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none"],
  [".gp-menu a", `display:flex;align-items:center;min-height:44px;padding:8px 12px;border-radius:9px;color:var(--gp-ink);font-weight:600;text-decoration:none`],
  [".gp-menu a:hover", "background:var(--gp-wash)"],
  [".gp-menu a[aria-current=page]", "background:var(--gp-tint);color:var(--gp-ink)"],
  [".gp-menu-wide", "display:none!important"],
  [".gp-menu-small summary", `display:inline-flex;align-items:center;min-height:44px;padding:8px 16px;border:1px solid var(--gp-line);border-radius:999px;font-weight:650;cursor:pointer;list-style:none`],
  [".gp-menu-small summary::-webkit-details-marker", "display:none"],
  [".gp-menu-small[open] ul", "margin-top:8px"],
  [".gp-header .gp-menu", "margin-left:auto"],
  [".gp-header .gp-menu-small[open] ul", "position:absolute;right:0;top:100%;z-index:2;min-width:200px;padding:8px;background:var(--gp-surface);border:1px solid var(--gp-line);border-radius:12px;box-shadow:0 1px 2px var(--gp-shadow),0 14px 32px -20px var(--gp-shade-top)"],
];
const MENU_WIDE: readonly Rule[] = [
  [".gp-menu .gp-menu-small", "display:none"],
  // As specific as the phone's `.gp-menu ul`, and later, so the row wins from the breakpoint up.
  [".gp-menu .gp-menu-wide", "display:flex!important;flex-direction:row;flex-wrap:wrap;gap:4px"],
];
const hasMenu = (doc: Pick<PageDocument, "blocks">): boolean => doc.blocks.some((b) => b.type === "menu");

const SLOTS: readonly Rule[] = [
  [".gp-slots", "display:flex;flex-direction:column;gap:16px"],
  [".gp-slot", "display:flex;flex-direction:column;gap:14px;padding:16px;border:1px dashed var(--gp-field-line);border-radius:12px"],
  [".gp-slot-label", `margin:0;font-size:${PAGE_TYPE.small}px;font-weight:650;color:var(--gp-muted)`],
];
const hasSlots = (doc: Pick<PageDocument, "blocks">): boolean => doc.blocks.some((b) => b.type === "personalise");

const CANVAS: readonly Rule[] = [
  [".ProseMirror", "outline:none;min-height:1.4em"],
  [":where(.ProseMirror) p", "margin:0"],
  [".gp-text .ProseMirror>:last-child", "margin-bottom:0"],
];

const STAND = "body{display:flex;flex-direction:column;min-height:100vh;min-height:100dvh}.gp-main{flex:1 0 auto}";

function variables(doc: Pick<PageDocument, "settings">, companyAccent: string | null): string {
  const c = pageColours(doc.settings, companyAccent);
  const vars: Record<string, string> = {
    ground: c.ground,
    surface: c.surface,
    ink: c.ink,
    muted: c.muted,
    line: c.line,
    link: c.link,
    accent: c.accent,
    "on-accent": c.onAccent,
    tint: c.tint,
    wash: c.wash,
    "field-line": c.fieldLine,
    error: c.error,
    focus: c.focus,
    "on-shade": c.onShade,
    "shade-top": c.shadeTop,
    "shade-bottom": c.shadeBottom,
    shadow: c.shadow,
    width: `${PAGE_WIDTHS[doc.settings.width]}px`,
    stage: `${PAGE_WIDTHS.wide}px`,
    font: PAGE_FONTS[doc.settings.type],
  };
  return Object.entries(vars)
    .map(([k, v]) => `--gp-${k}:${v}`)
    .join(";");
}

/** A selector list's own commas, not one inside `:is(…)` or `:has(…)`. */
export const SELECTOR_COMMA = /,(?![^(]*\))/;

const rulesText = (rules: readonly Rule[], scope: string | null) =>
  rules
    .map(([selector, body]) => {
      const sel = scope
        ? selector
            .split(SELECTOR_COMMA)
            .map((part) => (part === "body" ? `.${scope}` : `.${scope} ${part}`))
            .join(",")
        : selector;
      return `${sel}{${body}}`;
    })
    .join("");

/**
 * With `scope` (the editor's canvas), every rule is under that class, and the layout turns at the canvas's own width,
 * not the window's.
 */
export function pageStyle(doc: Pick<PageDocument, "settings" | "blocks">, companyAccent: string | null, scope: string | null = null): string {
  const root = scope ? `.${scope}` : ":root";
  const head = `${root}{${variables(doc, companyAccent)}}${scope ? `.${scope}{container:gpcanvas/inline-size}` : ""}`;
  const guide = hasGuide(doc);
  const menu = hasMenu(doc);
  const wideRules = [...wide(scope ? "cqi" : "vw"), ...(guide ? GUIDE_WIDE : []), ...(menu ? MENU_WIDE : [])];
  const up = scope ? `@container gpcanvas (min-width:${BREAK.canvas}px){${rulesText(wideRules, scope)}}` : `@media (min-width:${BREAK.page}px){${rulesText(wideRules, null)}}`;
  const extra = `${menu ? rulesText(MENU, scope) : ""}${hasSlots(doc) ? rulesText(SLOTS, scope) : ""}`;
  return `${head}${rulesText(BASE, scope)}${hasCaption(doc) ? rulesText(CAPTION, scope) : ""}${guide ? rulesText(GUIDE, scope) : ""}${extra}${up}${scope ? rulesText(CANVAS, scope) : STAND}`;
}

const attr = (value: string) => escapeHtml(value);

interface Ctx {
  page: PageContext;
  opts: RenderOptions;
  /** The page's privacy notice (its footer's), which a guide block links to beside its button; null for none. */
  privacy: string | null;
  hero: boolean;
  h1: string | null;
  pictures: number;
}

function inlineHtml(nodes: ReadonlyArray<InlineNode | PlainInline>): string {
  return nodes
    .map((n) => {
      if (n.type === "hardBreak") return "<br>";
      // A merge field cannot reach a page (its schema refuses one); if one ever does, its fallback stands in.
      if (n.type === "mergeField") return escapeHtml(n.attrs.fallback);
      let out = escapeHtml(n.text);
      const marks = "marks" in n ? (n.marks ?? []) : [];
      for (const m of marks) {
        if (m.type === "bold") out = `<strong>${out}</strong>`;
        else if (m.type === "italic") out = `<em>${out}</em>`;
        else if (m.type === "underline") out = `<u>${out}</u>`;
      }
      const link = marks.find((m) => m.type === "link");
      if (link && link.type === "link" && isSafeHref(link.attrs.href)) out = `<a href="${attr(link.attrs.href)}">${out}</a>`;
      return out;
    })
    .join("");
}

function trimmed(nodes: ReadonlyArray<Paragraph | ListNode>): Array<Paragraph | ListNode> {
  const out = [...nodes];
  while (out.length && out[out.length - 1]!.type === "paragraph" && !(out[out.length - 1] as Paragraph).content?.length) out.pop();
  return out;
}

function richHtml(nodes: ReadonlyArray<Paragraph | ListNode>): string {
  return trimmed(nodes)
    .map((n) => {
      if (n.type === "paragraph") return `<p>${n.content?.length ? inlineHtml(n.content) : "<br>"}</p>`;
      return listHtml(n);
    })
    .join("");
}

function listHtml(list: ListNode): string {
  const tag = list.type === "orderedList" ? "ol" : "ul";
  const start = list.type === "orderedList" && list.attrs?.start && list.attrs.start > 1 ? ` start="${Math.floor(list.attrs.start)}"` : "";
  const items = list.content
    .map((item) => `<li>${item.content.map((n) => (n.type === "paragraph" ? `<p>${n.content?.length ? inlineHtml(n.content) : ""}</p>` : listHtml(n))).join("")}</li>`)
    .join("");
  return `<${tag}${start}>${items}</${tag}>`;
}

/**
 * A visitor's browser never asks another site for anything a page shows: anything else, even in a stored document, is
 * not drawn (null).
 */
const imageUrl = (src: string): string | null => (OWN_IMAGE.test(src) ? src : null);
const OWN_LOGO = /^\/api\/public\/logo\?v=[0-9a-f]{16}$/;

/** A page link as an href: a block on the page as `#id`, else the checked address. Null when it is not one. */
const linkTo = (href: string): string | null => (href && isPageHref(href) ? href : null);

const ALIGN_CLASS = { left: "", center: " gp-center", right: " gp-right" } as const;
const alignClass = (a: unknown) => (a === "center" || a === "right" ? ALIGN_CLASS[a] : "");
const WIDTH_CLASS = { 100: "", 75: " gp-w75", 50: " gp-w50", 33: " gp-w33" } as const;
const SPACE_CLASS = { small: "gp-space-small", medium: "gp-space-medium", large: "gp-space-large" } as const;
const FRAME_CLASS = { 560: "gp-frame-560", 720: "gp-frame-720", 960: "gp-frame-960" } as const;
const BAND_CLASS = { accent: "gp-band-accent", tint: "gp-band-tint", plain: "gp-band-plain" } as const;
const LAYOUT_CLASS = { beside: "gp-hero-beside", below: "gp-hero-below", behind: "gp-hero-behind" } as const;

function picture(src: string, alt: string, c: Ctx, cls = ""): string {
  const size = c.page.images?.[src];
  const dims = size ? ` width="${Math.round(size.width)}" height="${Math.round(size.height)}"` : "";
  const lazy = c.pictures++ > 0 ? ' loading="lazy"' : "";
  const url = imageUrl(src);
  if (!url) return "";
  return `<img${cls ? ` class="${cls}"` : ""} src="${attr(url)}" alt="${attr(alt)}"${dims}${lazy} decoding="async">`;
}

function placeholder(title: string, line: string): string {
  return `<div class="gp-placeholder"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(line)}</span></div>`;
}

function button(label: string, href: string, c: Ctx, cls = "gp-button"): string {
  const to = linkTo(href);
  if (label && to) return `<a class="${cls}" href="${attr(to)}">${escapeHtml(label)}</a>`;
  if (label && c.opts.draft) return `<span class="${cls}">${escapeHtml(label)}</span>`;
  return "";
}

export function heroParts(b: HeroBlock, page: PageContext, opts: RenderOptions = {}): { classes: string; media: string; background: string; action: string } {
  const c: Ctx = { page, opts, privacy: null, hero: true, h1: null, pictures: 0 };
  const hasPicture = Boolean(b.image.src && imageUrl(b.image.src));
  const behind = b.layout === "behind" && hasPicture;
  const classes = `gp-hero ${BAND_CLASS[b.band] ?? BAND_CLASS.accent} ${LAYOUT_CLASS[b.layout] ?? LAYOUT_CLASS.beside}${hasPicture ? "" : " gp-hero-solo"}`;
  const pic = hasPicture ? picture(b.image.src, b.image.alt, c, behind ? "gp-hero-bg" : "") : "";
  const action = button(b.button.label, b.button.href, c);
  return {
    classes,
    background: behind ? `${pic}<div class="gp-hero-shade"></div>` : "",
    media: !behind && pic ? `<div class="gp-hero-media">${pic}</div>` : "",
    action: action ? `<div class="gp-hero-action">${action}</div>` : "",
  };
}

function heroHtml(b: HeroBlock, c: Ctx, id: string): string {
  const parts = heroParts(b, c.page, c.opts);
  c.pictures += parts.media || parts.background ? 1 : 0;
  const words = `<div class="gp-hero-words"><h1 class="gp-hero-title">${escapeHtml(b.heading)}</h1>${b.text ? `<p class="gp-hero-text">${escapeHtml(b.text)}</p>` : ""}${parts.action}</div>`;
  return `<section class="${parts.classes}"${id}>${parts.background}<div class="gp-wrap gp-hero-inner">${words}${parts.media}</div></section>`;
}

const AUTOCOMPLETE: Record<string, string> = { first_name: "given-name", last_name: "family-name", company: "organization" };

/** Never passed on to a form's frame as they are. */
const NOT_CARRIED = new Set(["gk", "signup", "guide"]);

/**
 * The frame's address is the one door that shows a form (`lib/forms/show.ts`), on the page's own host so the page's
 * cookies reach it; the door checks everything the frame names and believes none. The editor's canvas and previews
 * draw a stand-in, so no showing is recorded.
 */
function formHtml(b: FormBlock, c: Ctx): string {
  const form = b.formId ? c.page.forms[b.formId] : undefined;
  if (!form) return c.opts.draft || c.opts.preview ? placeholder("Sign-up form", b.formId ? "The form chosen here is not one of your live forms." : "Choose a sign-up form for this block.") : "";
  const card = b.style === "card" ? " gp-form-card" : "";
  if (form.state !== "open") {
    const words = form.state === "archived" ? PUBLIC_FORM_COPY.archived : PUBLIC_FORM_COPY.closed;
    return `<div class="gp-form${card}"><div class="gp-answer" role="status"><h3>${escapeHtml(words.title)}</h3><p>${escapeHtml(words.body)}</p></div></div>`;
  }
  if (c.opts.draft || c.opts.preview) return placeholder(`Sign-up form: ${form.title}`, "Shown here from Pampas once the page is live.");
  // The practice Pampas (a preview or the demo) serves no address: its form is drawn in place, marked as practice.
  if (c.page.practicePampas) return practicePampasHtml({ id: b.id, title: form.title }, c, `pf_practice_${form.key}`);
  const query = new URLSearchParams(c.page.query ?? "");
  const handle = query.get("gk") ?? undefined;
  for (const name of NOT_CARRIED) query.delete(name);
  const src = formShowAddress(form.key, c.page.postId ? { post: c.page.postId } : { page: c.page.pageId }, { k: handle, variant: c.page.variant ?? undefined, carry: query });
  const frame = `<iframe class="gp-frame ${FRAME_CLASS[560]}" data-growth-frame data-origin="${attr(c.page.pampasOrigin ?? "")}" src="${attr(src)}" title="${attr(form.title)}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  // No card of the page's round it and no heading of the block's above it: the form inside wears its own.
  return `<div class="gp-form" data-form-block>${frame}</div>`;
}

export const GUIDE_STATES = ["done", "invalid", "captcha", "too_many", "closed", "archived"] as const;

/**
 * The newsletter box is unticked, with its form's exact consent wording. It posts what the guide's route reads
 * (`app/api/public/guides/[key]/route.ts`): `email`, the guide's fields, `join`, `started`, the honeypot, `page`, and
 * in a blog post, `post`.
 */
function guideHtml(b: GuideBlock, c: Ctx): string {
  const guide = b.guideId ? c.page.guides?.[b.guideId] : undefined;
  if (!guide) return c.opts.draft || c.opts.preview ? placeholder("Guide", b.guideId ? "The guide chosen here is not one of your guides." : "Choose a guide for this block.") : "";
  const look = b.style === "card" ? " gp-form-card" : " gp-guide-plain";
  const cover = b.showCover && guide.cover && imageUrl(guide.cover) ? `<div class="gp-guide-cover">${picture(guide.cover, "", c)}</div>` : "";
  const head = `<div class="gp-form-head"><h2 class="gp-h2">${escapeHtml(guide.title)}</h2>${guide.description ? `<p class="gp-form-intro">${escapeHtml(guide.description)}</p>` : ""}</div>`;
  const note = (name: string, words: string, shown = false) => `<p class="gp-note" data-note="${name}" role="${name === "preview" ? "status" : "alert"}"${shown ? "" : " hidden"}>${escapeHtml(words)}</p>`;
  if (guide.state !== "open") {
    return `<div class="gp-form gp-guide${look}" data-guide-block>${cover}${head}<div class="gp-answer" role="status"><p class="gp-note">${escapeHtml(guide.state === "archived" ? GUIDE_REQUEST_COPY.archived : GUIDE_REQUEST_COPY.closed)}</p></div></div>`;
  }
  const at = (name: string) => `g-${b.id}-${name}`;
  const came = c.page.guide ?? null;
  const errorSlot = (name: string) => `<p class="gp-error" id="${at(name)}-error" data-error-for="${name}" data-field="${at(name)}" hidden></p>`;
  const input = (f: GuideView["fields"][number]) => {
    const name = f.field === "attribute" ? "" : f.field;
    if (!name) return "";
    const optional = f.required ? "" : ` <span class="gp-optional">(optional)</span>`;
    return `<div class="gp-field"><label class="gp-label" for="${at(name)}">${escapeHtml(f.label)}${optional}</label><input class="gp-input" id="${at(name)}" name="${name}" type="text" autocomplete="${AUTOCOMPLETE[name] ?? "off"}" maxlength="200"${f.required ? " required" : ""} aria-describedby="${at(name)}-error">${errorSlot(name)}</div>`;
  };
  const named = guide.fields.filter((f) => f.field === "first_name" || f.field === "last_name");
  const rest = guide.fields.filter((f) => f.field !== "first_name" && f.field !== "last_name");
  const stamp = c.page.stamps?.[guide.id];
  const captcha = guide.captcha && c.page.captcha ? `<div class="${c.page.captcha.provider === "turnstile" ? "cf-turnstile" : "h-captcha"}" data-sitekey="${attr(c.page.captcha.siteKey)}"></div>` : "";
  const box =
    guide.topicBox && guide.newsletterAsk === "box"
      ? `<div class="gp-field"><label class="gp-check gp-consent"><input type="checkbox" name="join" value="yes" id="${at("join")}"><span>${escapeHtml(guide.topicBox.wording)}</span></label></div>`
      : "";
  const also = guide.topicBox && guide.newsletterAsk !== "box" ? `<p class="gp-guide-way">${escapeHtml(GUIDE_COPY.alsoGet(guide.topicBox.topics))}</p>` : "";
  const privacy = c.privacy && isSafeHref(c.privacy) ? `<p class="gp-fine"><a href="${attr(c.privacy)}">${escapeHtml(GUIDE_REQUEST_COPY.privacy)}</a></p>` : "";
  const fields = [
    `<input type="hidden" name="started" value="${attr(stamp?.started ?? "")}">`,
    `<input type="hidden" name="page" value="${attr(c.page.pageId)}">`,
    c.page.postId ? `<input type="hidden" name="post" value="${attr(c.page.postId)}">` : "",
    `<div class="gp-field"><label class="gp-label" for="${at("email")}">${escapeHtml(GUIDE_COPY.emailAddress)}</label><input class="gp-input" id="${at("email")}" name="email" type="email" autocomplete="email" inputmode="email" maxlength="254" required aria-describedby="${at("email")}-error">${errorSlot("email")}</div>`,
    named.length === 2 ? `<div class="gp-pair">${named.map(input).join("")}</div>` : named.map(input).join(""),
    rest.map(input).join(""),
    `<div class="gp-trap" aria-hidden="true"><label>Leave this empty<input type="text" name="${attr(stamp?.honeypot ?? "hp_")}" tabindex="-1" autocomplete="off" value=""></label></div>`,
    box,
    captcha,
    `<p class="gp-guide-way">${escapeHtml(GUIDE_COPY.deliveryNote[guide.delivery])}</p>`,
    note("invalid", GUIDE_REQUEST_COPY.invalid, came === "invalid"),
    note("captcha", GUIDE_REQUEST_COPY.captcha, came === "captcha"),
    note("too_many", GUIDE_REQUEST_COPY.tooMany, came === "too_many"),
    note("preview", GUIDE_REQUEST_COPY.preview),
    also,
    `<button class="gp-button" type="submit">${escapeHtml(guide.buttonLabel)}</button>`,
    privacy,
  ].join("");
  const done = came === "done";
  const panel = (name: string, body: string, shown: boolean) => `<div class="gp-answer" data-answer="${name}" tabindex="-1" role="status"${shown ? "" : " hidden"}>${body}</div>`;
  // The link to download is set by the script from the answer, never written here.
  const download = guide.delivery === "both" ? `<p class="gp-guide-get"><a class="gp-button" data-download hidden>${escapeHtml(GUIDE_REQUEST_COPY.downloadNow)}</a></p>` : "";
  const answers = [
    panel("done", `<h3>${escapeHtml(GUIDE_REQUEST_COPY.doneTitle)}</h3><p>${escapeHtml(guide.afterMessage)}</p>${download}`, done),
    panel("closed", `<p class="gp-note">${escapeHtml(GUIDE_REQUEST_COPY.closed)}</p>`, came === "closed"),
    panel("archived", `<p class="gp-note">${escapeHtml(GUIDE_REQUEST_COPY.archived)}</p>`, came === "archived"),
  ].join("");
  const preview = c.opts.preview || c.opts.draft ? " data-preview" : "";
  const shut = came === "closed" || came === "archived";
  const formTag = `<form class="gp-fields" data-growth-guide${preview} method="post" action="/api/public/guides/${encodeURIComponent(guide.key)}" novalidate${done || shut ? " hidden" : ""}>${fields}</form>`;
  return `<div class="gp-form gp-guide${look}" data-guide-block>${cover}${head}${formTag}${answers}</div>`;
}

function pampasHtml(b: PampasBlock, c: Ctx): string {
  const title = b.title || "A form";
  if (!b.url) return c.opts.draft || c.opts.preview ? placeholder("Pampas form", "Give the form's share link in its settings.") : "";
  if (c.opts.draft || c.opts.preview) return placeholder(`Pampas form: ${title}`, "Shown here from Pampas once the page is live.");
  let src: URL;
  try {
    src = new URL(b.url);
  } catch {
    return "";
  }
  if (src.protocol !== "https:" || !c.page.pampasOrigin || src.origin !== c.page.pampasOrigin) return "";
  if (c.page.practicePampas) return practicePampasHtml(b, c, src.pathname.replace(/^\/f\//, "").replace(/\/$/, ""));
  src.searchParams.set("embed", "1");
  return `<iframe class="gp-frame ${FRAME_CLASS[b.height] ?? FRAME_CLASS[720]}" src="${attr(src.toString())}" title="${attr(title)}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
}

export interface PracticePampasFormView {
  title: string;
  kind: "signup" | "survey";
  agreement?: string;
  questions?: readonly PampasSurveyQuestion[];
}

/**
 * Nothing serves the practice Pampas's address to a browser, so the block draws the practice form itself, every field
 * disabled and nothing to post to.
 */
function practicePampasHtml(b: Pick<PampasBlock, "id" | "title">, c: Ctx, key: string): string {
  const form = c.page.practicePampas?.[key];
  const mark = `<p class="gp-note" data-practice-pampas><strong>${escapeHtml(PRACTICE_PAMPAS_BLOCK_COPY.chip)}</strong> ${escapeHtml(PRACTICE_PAMPAS_BLOCK_COPY.line)}</p>`;
  if (!form) return `<div class="gp-form gp-form-card">${mark}</div>`;
  const at = (name: string) => attr(`pp-${b.id}-${name}`);
  const text = (name: string, label: string, type = "text") => `<div class="gp-field"><label class="gp-label" for="${at(name)}">${escapeHtml(label)}</label><input class="gp-input" id="${at(name)}" type="${type}"></div>`;
  const check = (name: string, label: string, type: "checkbox" | "radio", group = name) => `<label class="gp-check"><input type="${type}" name="${at(group)}" id="${at(name)}"><span>${escapeHtml(label)}</span></label>`;
  const question = (q: PampasSurveyQuestion, i: number): string => {
    const name = `q${i}`;
    if (q.options?.length) {
      const many = q.type === "multi_select" || q.type === "ranking";
      return `<fieldset class="gp-topics"><legend class="gp-label">${escapeHtml(q.label)}</legend>${q.options.map((o, j) => check(`${name}-${j}`, o.label, many ? "checkbox" : "radio", name)).join("")}</fieldset>`;
    }
    if (q.type === "yes_no") return `<fieldset class="gp-topics"><legend class="gp-label">${escapeHtml(q.label)}</legend>${check(`${name}-yes`, "Yes", "radio", name)}${check(`${name}-no`, "No", "radio", name)}</fieldset>`;
    if (q.scale) {
      const steps = Array.from({ length: Math.max(0, Math.min(11, q.scale.max - q.scale.min + 1)) }, (_, j) => q.scale!.min + j);
      return `<fieldset class="gp-topics"><legend class="gp-label">${escapeHtml(q.label)}</legend>${steps.map((n) => check(`${name}-${n}`, String(n), "radio", name)).join("")}</fieldset>`;
    }
    if (q.type === "long_text") return `<div class="gp-field"><label class="gp-label" for="${at(name)}">${escapeHtml(q.label)}</label><textarea class="gp-input" id="${at(name)}" rows="4"></textarea></div>`;
    return text(name, q.label, q.type === "email" ? "email" : q.type === "number" ? "number" : q.type === "date" ? "date" : "text");
  };
  const fields =
    form.kind === "signup"
      ? [
          text("email", PUBLIC_FORM_COPY.email, "email"),
          `<div class="gp-pair">${text("first", PRACTICE_PAMPAS_BLOCK_COPY.firstName)}${text("last", PRACTICE_PAMPAS_BLOCK_COPY.lastName)}</div>`,
          text("company", PRACTICE_PAMPAS_BLOCK_COPY.company),
          form.agreement ? `<div class="gp-field"><label class="gp-check gp-consent"><input type="checkbox" id="${at("agree")}"><span>${escapeHtml(form.agreement)}</span></label></div>` : "",
        ].join("")
      : (form.questions ?? []).map(question).join("");
  const head = `<div class="gp-form-head"><h3>${escapeHtml(b.title || form.title)}</h3></div>`;
  const button = `<p><button class="gp-button" type="button" disabled>${escapeHtml(PRACTICE_PAMPAS_BLOCK_COPY.send)}</button></p>`;
  // The page's own classes only, so no live page's stylesheet changes.
  return `<div class="gp-form gp-form-card" data-practice-pampas-form>${head}<fieldset class="gp-topics" disabled><div class="gp-fields">${mark}${fields}${button}</div></fieldset></div>`;
}

/**
 * Large and small are its size, never a skipped level: the page's h1 is its hero (or, with none, its first large
 * heading), every other heading an h2, and a column's an h3.
 */
function headingTag(b: Extract<AnyPageBlock, { type: "heading" }>, c: Ctx, inColumn: boolean): string {
  if (!inColumn && c.h1 === b.id) return "h1";
  return inColumn ? "h3" : "h2";
}

function blockInner(b: AnyPageBlock, c: Ctx, inColumn = false): string {
  switch (b.type) {
    case "hero":
      return heroHtml(b, c, "");
    case "heading": {
      if (!b.content.length) return "";
      const tag = headingTag(b, c, inColumn);
      return `<${tag} class="${b.level === 1 ? "gp-h1" : "gp-h2"} gp-prose${alignClass(b.align)}">${inlineHtml(b.content)}</${tag}>`;
    }
    case "text": {
      const inner = richHtml(b.content.content);
      return inner ? `<div class="gp-text gp-prose${alignClass(b.align)}">${inner}</div>` : "";
    }
    case "image": {
      if (!b.src || !imageUrl(b.src)) return "";
      const img = picture(b.src, b.alt, c);
      const to = linkTo(b.href);
      const mid = b.align === "center" ? " gp-mid" : "";
      const inner = to ? `<a href="${attr(to)}">${img}</a>` : img;
      if (b.caption) return `<figure class="gp-figure${WIDTH_CLASS[b.width] ?? ""}${mid}">${inner}<figcaption class="gp-caption">${escapeHtml(b.caption)}</figcaption></figure>`;
      return `<div class="gp-figure${WIDTH_CLASS[b.width] ?? ""}${mid}">${inner}</div>`;
    }
    case "button": {
      const inner = button(b.label, b.href, c);
      return inner ? `<div class="gp-actions${alignClass(b.align)}">${inner}</div>` : "";
    }
    case "form":
      return formHtml(b, c);
    case "guide":
      return guideHtml(b, c);
    case "pampas_form":
      return pampasHtml(b, c);
    case "booking":
      return bookingHtml(b, c.page, c.opts);
    case "quote":
      if (!b.content.length) return "";
      return `<figure class="gp-quote gp-prose"><blockquote><p>${inlineHtml(b.content)}</p></blockquote>${b.attribution ? `<figcaption>${escapeHtml(b.attribution)}</figcaption>` : ""}</figure>`;
    case "testimonials":
      return wallHtml(b, c);
    case "divider":
      return `<hr class="gp-rule">`;
    case "spacer":
      return `<div class="${SPACE_CLASS[b.size] ?? SPACE_CLASS.medium}" aria-hidden="true"></div>`;
    case "languages":
      return languagesHtml(c);
    case "columns": {
      const columns = b.columns.map((col) => `<div class="gp-col">${col.blocks.map((child) => blockInner(child, c, true)).join("")}</div>`).join("");
      return `<div class="gp-cols gp-cols-${b.columns.length === 3 ? 3 : 2}">${columns}</div>`;
    }
    case "personalise": {
      // A visitor's page arrives with the block already replaced by its chosen slot (`./personalise.ts`); drawn whole, it
      // is a preview, where both slots show, labelled. Anywhere else, only the slot for everyone else.
      const slot = (blocks: readonly AnyPageBlock[]) => blocks.map((child) => blockInner(child, c, true)).join("");
      if (!(c.opts.draft || c.opts.preview)) return slot(b.no);
      const who = b.for.who === "topic" ? "Visitors you know who are subscribed to the topic" : "Visitors you remember and have joined";
      return `<div class="gp-slots"><div class="gp-slot"><p class="gp-slot-label">${escapeHtml(`${who} see:`)}</p>${slot(b.yes)}</div><div class="gp-slot"><p class="gp-slot-label">Everyone else sees:</p>${slot(b.no)}</div></div>`;
    }
    case "menu":
      return menuHtml(c);
  }
}

/** The current page's item is marked `aria-current`. No script. */
function menuHtml(c: Ctx): string {
  const items = c.page.menu ?? [];
  if (!items.length) return c.opts.draft || c.opts.preview ? placeholder("Menu", "Your site's menu is drawn here once it is published on the Menu screen.") : "";
  const list = (cls: string) =>
    `<ul class="${cls}">${items.map((i) => (linkTo(i.href) || /^\/[a-z0-9/-]*$/.test(i.href) ? `<li><a href="${attr(i.href)}"${i.current ? ` aria-current="page"` : ""}>${escapeHtml(i.label)}</a></li>` : "")).join("")}</ul>`;
  return `<nav class="gp-menu" aria-label="Menu"><details class="gp-menu-small"><summary>Menu</summary>${list("gp-menu-list")}</details>${list("gp-menu-list gp-menu-wide")}</nav>`;
}

/**
 * One that may not be used is left out; in the editor it is a dashed tile saying why. A wall with nothing to show is
 * not drawn.
 */
function wallHtml(b: Extract<AnyPageBlock, { type: "testimonials" }>, c: Ctx): string {
  const editing = c.opts.draft || c.opts.preview;
  const items = b.testimonialIds.flatMap((id) => {
    const t = c.page.testimonials?.[id];
    if (t) {
      const by = [t.name ? `<strong>${escapeHtml(t.name)}</strong>` : "", b.showDetail && t.detail ? escapeHtml(t.detail) : ""].filter(Boolean).join(", ");
      return [`<li><figure class="gp-wall-item"><blockquote><p>${escapeHtml(t.words)}</p></blockquote>${by ? `<figcaption>${by}</figcaption>` : ""}</figure></li>`];
    }
    const gap = editing ? c.page.wallGaps?.[id] : undefined;
    return gap ? [`<li><figure class="gp-wall-item gp-wall-gap"><figcaption>${escapeHtml(gap)}</figcaption></figure></li>`] : [];
  });
  if (!items.length) return editing ? placeholder("Testimonial wall", b.testimonialIds.length ? "None of the testimonials chosen here can be shown now." : "Choose agreed testimonials for this wall.") : "";
  const heading = b.heading ? `<h2 class="gp-h2 gp-prose">${escapeHtml(b.heading)}</h2>` : "";
  return `<section class="gp-wall">${heading}<ul class="${b.layout === "list" ? "gp-wall-list" : "gp-wall-grid"}">${items.join("")}</ul></section>`;
}

function languagesHtml(c: Ctx): string {
  const group = c.page.languages ?? [];
  if (group.length < 2) return c.opts.draft ? placeholder("Languages", "Links to this page in your other languages appear here once a translation is live.") : "";
  // The base's link says the visitor chose its language, so the base serves itself rather than sending them back to the
  // translation their browser prefers; a translation's own address never redirects.
  const items = group.map((l) =>
    l.current
      ? `<li><span aria-current="page" lang="${attr(l.code)}" class="gp-lang-current">${escapeHtml(l.name)}</span></li>`
      : `<li><a href="${attr(l.base ? chosenHref(l.href, l.code) : l.href)}" hreflang="${attr(l.code)}" lang="${attr(l.code)}">${escapeHtml(l.name)}</a></li>`,
  );
  return `<nav class="gp-langs" aria-label="Languages"><ul>${items.join("")}</ul></nav>`;
}

function contextFor(doc: Pick<PageDocument, "blocks"> & { settings?: Pick<PageDocument["settings"], "footer"> }, page: PageContext, opts: RenderOptions): Ctx {
  const hero = doc.blocks.some((b) => b.type === "hero");
  const first = hero ? null : doc.blocks.find((b) => b.type === "heading" && b.level === 1 && b.content.length);
  return { page, opts, privacy: doc.settings?.footer.privacyUrl || null, hero, h1: first?.id ?? null, pictures: 0 };
}

/** Without the page's frame around it. Unfinished parts are drawn as placeholders (`draft`). */
export function pageBlockHtml(doc: Pick<PageDocument, "blocks"> & { settings?: Pick<PageDocument["settings"], "footer"> }, b: AnyPageBlock, page: PageContext, opts: RenderOptions = { draft: true }): string {
  return blockInner(b, { ...contextFor(doc, page, opts), pictures: 1 });
}

export function headerHtml(doc: Pick<PageDocument, "settings">, page: Pick<PageContext, "company">, aside = ""): string {
  if (!doc.settings.header.show) return "";
  const hasLogo = page.company.logoUrl && OWN_LOGO.test(page.company.logoUrl);
  // A company with neither a logo nor a name yet gets no header: never a stand-in name.
  if (!hasLogo && !page.company.name) return "";
  const mark = hasLogo ? `<img class="gp-logo" src="${attr(page.company.logoUrl!)}" alt="${attr(page.company.name)}">` : `<p class="gp-company">${escapeHtml(page.company.name)}</p>`;
  return `<header class="gp-header"><div class="gp-wrap">${mark}${aside}</div></header>`;
}

/** The address's lines, without the company's name again when the address begins with it. */
function addressLines(page: PageContext): string[] {
  const lines = (page.company.address ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines[0]?.toLowerCase() === page.company.name.trim().toLowerCase() ? lines.slice(1) : lines;
}

export function footerHtml(doc: PageDocument, page: PageContext): string {
  const f = doc.settings.footer;
  const lines = f.address ? addressLines(page) : [];
  const privacy = f.privacyUrl && isSafeHref(f.privacyUrl) ? `<p><a href="${attr(f.privacyUrl)}">Privacy notice</a></p>` : "";
  const name = page.company.name ? `<p class="gp-footer-name">${escapeHtml(page.company.name)}</p>` : "";
  const parts = `${name}${f.words ? `<p>${escapeHtml(f.words)}</p>` : ""}${lines.length ? `<p>${lines.map(escapeHtml).join("<br>")}</p>` : ""}${privacy}`;
  if (!parts) return "";
  return `<footer class="gp-footer"><div class="gp-wrap">${parts}</div></footer>`;
}

/**
 * Pictures from the page's own address only: a published page makes no request to anyone else. A preview in the app
 * is a sandboxed frame whose own origin is nobody's, so there the app's own address is named for the pictures it
 * shows.
 */
function policy(styleHash: string, scriptHashes: readonly string[], page: PageContext, frames: boolean, captchaOn: boolean, preview: boolean, trackingHash: string | null = null, cardStyleHash: string | null = null, formLeaves = false, formFrames = false): string {
  const base = new URL(page.baseUrl).origin;
  const captcha = scriptHashes.length && captchaOn && page.captcha ? CAPTCHA_ORIGINS[page.captcha.provider] : null;
  const scripts = [...scriptHashes, ...(trackingHash ? [trackingHash] : [])].map((h) => `'${h}'`);
  // A sign-up form's frame starts at the page's own host (the one door that shows a form), which sends it on to the form
  // on Pampas, or to Swift's own address when the form takes no sign-ups now.
  const frameSrc = [...(formFrames ? ["'self'", base] : []), ...((frames || formFrames) && page.pampasOrigin ? [page.pampasOrigin] : []), ...(captcha?.frame ?? [])];
  return [
    "default-src 'none'",
    `img-src 'self'${preview ? ` ${base}` : ""} data:`,
    `style-src '${styleHash}'${cardStyleHash ? ` '${cardStyleHash}'` : ""}${captcha?.style.length ? ` ${captcha.style.join(" ")}` : ""}`,
    `script-src ${scripts.length ? `${scripts.join(" ")}${captcha ? ` ${captcha.script.join(" ")}` : ""}` : "'none'"}`,
    `frame-src ${frameSrc.length ? frameSrc.join(" ") : "'none'"}`,
    // A short link's password form answers a right password with a redirect to the link's place, almost always another
    // address, and Chrome and Safari hold a form's redirects to this rule too: that one notice lets a form leave for any
    // https address (nothing in it names which; the page has no script).
    `form-action 'self'${formLeaves ? " https:" : ""}`,
    "base-uri 'none'",
    `connect-src 'self'${captcha?.connect.length ? ` ${captcha.connect.join(" ")}` : ""}`,
  ].join("; ");
}

export interface ShellInput {
  doc: Pick<PageDocument, "settings" | "blocks">;
  page: PageContext;
  title: string;
  description: string;
  /** The link card's picture, its whole address, or null. */
  image: string | null;
  index: boolean;
  body: string;
  /** The frame script: only when a sign-up form's frame is on the page. */
  script: boolean;
  /** Only when a guide that takes requests is on the page. */
  guideScript?: boolean;
  frames: boolean;
  captchaScript: string | null;
  preview?: boolean;
  ogType?: "website" | "article";
  siteName?: string;
  /** Each line built by the caller from escaped values. */
  extraHead?: readonly string[];
  /** Appended to the page's before it is hashed, so the one policy still covers all of it. */
  extraStyle?: string;
  /** A short link's cards: an unfurl shows nothing of a link. */
  noCard?: boolean;
  /** A short link's password form, whose right answer redirects. */
  formLeaves?: boolean;
}

/** A blog post draws with it too, adding its own head lines and style. */
export function pageShell(input: ShellInput): RenderedPage {
  const { doc, page } = input;
  const style = `${pageStyle(doc, page.companyAccent)}${input.extraStyle ?? ""}`;
  const styleHash = `sha256-${sha256Base64(style)}`;
  const scriptHash = input.script ? FRAME_SCRIPT_HASH : null;
  const tracking = input.preview ? null : (page.tracking?.script ?? null);
  const trackingHash = tracking ? `sha256-${sha256Base64(tracking)}` : null;
  // The policy names it too, or the card would be drawn bare.
  const cardStyle = tracking ? (page.tracking?.style ?? null) : null;
  const cardStyleHash = cardStyle ? `sha256-${sha256Base64(cardStyle)}` : null;
  const guideHash = input.guideScript ? GUIDE_SCRIPT_HASH : null;
  const scriptHashes = [scriptHash, guideHash].filter((h): h is string => h !== null);
  const colours = pageColours(doc.settings, page.companyAccent);
  const icon = doc.settings.icon ? imageUrl(doc.settings.icon) : null;
  const head = [
    `<meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${attr(policy(styleHash, scriptHashes, page, input.frames, input.captchaScript !== null, input.preview === true, trackingHash, cardStyleHash, input.formLeaves === true, input.script))}">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${escapeHtml(input.title)}</title>`,
    input.description ? `<meta name="description" content="${attr(input.description)}">` : "",
    `<link rel="canonical" href="${attr(page.address)}">`,
    ...((page.languages?.length ?? 0) > 1
      ? [...page.languages!.map((l) => `<link rel="alternate" hreflang="${attr(l.code)}" href="${attr(l.href)}">`), ...page.languages!.filter((l) => l.base).map((l) => `<link rel="alternate" hreflang="x-default" href="${attr(l.href)}">`)]
      : []),
    `<meta name="robots" content="${input.index ? "index, follow" : "noindex, nofollow"}">`,
    ...(input.noCard
      ? []
      : [
          `<meta property="og:type" content="${input.ogType === "article" ? "article" : "website"}">`,
          `<meta property="og:title" content="${attr(input.title)}">`,
          input.description ? `<meta property="og:description" content="${attr(input.description)}">` : "",
          `<meta property="og:url" content="${attr(page.address)}">`,
          input.image ? `<meta property="og:image" content="${attr(input.image)}">` : "",
          (input.siteName ?? page.company.name) ? `<meta property="og:site_name" content="${attr(input.siteName ?? page.company.name)}">` : "",
          `<meta name="twitter:card" content="${input.image ? "summary_large_image" : "summary"}">`,
        ]),
    `<link rel="icon" href="${icon ? attr(icon) : "data:,"}">`,
    `<meta name="theme-color" content="${colours.accent}">`,
    ...(input.extraHead ?? []),
    `<style>${style}</style>`,
  ]
    .filter(Boolean)
    .join("\n");
  const own = `${input.script ? `\n<script>${FRAME_SCRIPT}</script>` : ""}${input.guideScript ? `\n<script>${GUIDE_SCRIPT}</script>` : ""}`;
  const scripts = `${own ? `${own}${input.captchaScript ? `\n<script src="${attr(input.captchaScript)}" async defer></script>` : ""}` : ""}${tracking ? `\n<script>${tracking}</script>` : ""}`;
  const html = `<!doctype html>\n<html lang="${attr(doc.settings.language)}">\n<head>\n${head}\n</head>\n<body>\n${input.body}${scripts}\n</body>\n</html>\n`;
  return { html, hashes: { style: styleHash, script: scriptHash, ...(guideHash ? { guideScript: guideHash } : {}), ...(tracking ? { tracking: trackingHash } : {}) } };
}

/** What is unfinished (a button with no link, an image with no picture) is left out. */
export function renderPage(whole: PageDocument, page: PageContext, opts: RenderOptions = {}): RenderedPage {
  // A personalised block drawn for a visitor is its slot for everyone else, unless the caller chose its slot already.
  const doc = opts.preview || opts.draft ? whole : withSlots(whole, () => "no");
  const c = contextFor(doc, page, opts);
  const first = doc.blocks[0];
  const headMenu = first?.type === "menu" && headerHtml(doc, page) ? blockInner(first, c) : "";
  const blocks = (headMenu ? doc.blocks.slice(1) : doc.blocks)
    .map((b) => {
      const id = ` id="${attr(b.id)}"`;
      if (b.type === "hero") return heroHtml(b, c, id);
      const inner = blockInner(b, c);
      return inner ? `<div class="gp-wrap${b.type === "heading" ? " gp-head" : ""}"${id}>${inner}</div>` : "";
    })
    .filter(Boolean)
    .join("\n");
  // A sign-up form's frame is drawn only on the page a visitor gets, and never for the practice Pampas, which serves none.
  const formsShown = !opts.preview && !opts.draft && !page.practicePampas && doc.blocks.some((b) => b.type === "form" && b.formId && page.forms[b.formId]?.state === "open");
  const guidesShown = doc.blocks.some((b) => b.type === "guide" && b.guideId && page.guides?.[b.guideId]?.state === "open" && page.guide !== "done");
  const captchaOn = doc.blocks.some((b) => b.type === "guide" && b.guideId && page.guides?.[b.guideId]?.captcha) && Boolean(page.captcha);
  const frames = !opts.preview && doc.blocks.some((b) => b.type === "pampas_form" && b.url);
  const s = doc.settings;
  return pageShell({
    doc,
    page,
    title: s.title || page.name,
    description: s.description,
    // The link card's picture is read by link-preview services, not drawn on the page: its whole address.
    image: s.image && imageUrl(s.image) ? `${new URL(page.address).origin}${s.image}` : null,
    index: s.index,
    body: `${headerHtml(doc, page, headMenu)}\n<main class="gp-main">\n${blocks}\n</main>\n${footerHtml(doc, page)}`,
    script: formsShown && !opts.noScript,
    guideScript: guidesShown && !opts.noScript,
    frames,
    captchaScript: captchaOn ? page.captcha!.script : null,
    preview: Boolean(opts.preview || opts.draft),
  });
}

/** No script; nothing names where the link goes. */
export interface NoticeForm {
  action: string;
  label: string;
  button: string;
  error?: string | null;
  qr: boolean;
  closed?: boolean;
}

function noticeForm(f: NoticeForm): string {
  if (f.closed) return f.error ? `<p class="gp-error" role="alert">${escapeHtml(f.error)}</p>` : "";
  const error = f.error ? `<p class="gp-error" id="gp-pw-error" role="alert">${escapeHtml(f.error)}</p>` : "";
  return (
    `<form class="gp-fields gp-notice-form" method="post" action="${attr(f.action)}">` +
    (f.qr ? `<input type="hidden" name="qr" value="1">` : "") +
    `<div class="gp-field"><label class="gp-label" for="gp-pw">${escapeHtml(f.label)}</label>` +
    `<input class="gp-input" id="gp-pw" name="password" type="password" autocomplete="off" required maxlength="256"${f.error ? ` aria-invalid="true" aria-describedby="gp-pw-error"` : ""}>${error}</div>` +
    `<div class="gp-actions"><button class="gp-button" type="submit">${escapeHtml(f.button)}</button></div></form>`
  );
}

/**
 * The same card as `components/reader/ReaderFrame.tsx`, by the same measures (`READER_CARD`), so the two cannot part.
 * A notice only tells: no line says whose page it is.
 */
const NOTICE_CARD: readonly Rule[] = [
  [".gp-reader", "box-sizing:border-box;display:grid;justify-items:center;align-items:center;min-height:100vh;padding:48px 16px"],
  [
    ".gp-reader-card",
    `box-sizing:border-box;display:grid;gap:${READER_CARD.gap.px}px;width:min(100%,${READER_CARD.width}px);padding:${cardPadding(READER_CARD.padding)};border:1px solid var(--gp-line);border-top:${READER_CARD.accentTop}px solid var(--gp-accent);border-radius:16px;background:var(--gp-surface);box-shadow:0 4px 16px var(--gp-shadow);font-size:16px`,
  ],
  [".gp-reader-brand", `display:flex;align-items:center;min-height:${READER_CARD.logo}px;margin:0 0 8px`],
  [".gp-reader-brand .gp-logo", `height:${READER_CARD.logo}px`],
  [".gp-reader-company", "display:inline-flex;align-items:center;gap:8px;margin:0;font-size:14px;font-weight:700;letter-spacing:-.005em"],
  [".gp-reader-initial", `display:inline-grid;place-items:center;width:${READER_CARD.initial}px;height:${READER_CARD.initial}px;border-radius:8px;background:var(--gp-accent);color:var(--gp-on-accent);font-size:13px;font-weight:700`],
  [".gp-reader-title", "margin:0;font-size:clamp(20px,0.6vw + 17px,26px);line-height:1.15;font-weight:700;letter-spacing:-.015em;text-wrap:balance"],
  [".gp-reader-intro", "margin:0;color:var(--gp-muted);line-height:1.5;text-wrap:pretty"],
  [".gp-reader .gp-notice-form", "max-width:none;margin-top:0"],
  [".gp-reader .gp-error", "color:var(--gp-error)"],
];
const NOTICE_CARD_PHONE: readonly Rule[] = [
  [".gp-reader", "align-items:start;padding:16px 12px"],
  [".gp-reader-card", `padding:${cardPadding(READER_CARD.phonePadding)};box-shadow:0 1px 2px var(--gp-shadow)`],
];

export function renderNotice(
  page: Pick<PageContext, "company" | "companyAccent" | "baseUrl" | "address">,
  words: { title: string; body: string },
  opts: { form?: NoticeForm; noCard?: boolean; link?: { href: string; words: string } } = {},
): RenderedPage {
  const doc: PageDocument = { version: 1, blocks: [], settings: { title: "", description: "", image: "", icon: "", index: false, language: "en", width: "standard", background: "white", accent: "brand", type: "sans", header: { show: true }, footer: { words: "", privacyUrl: "", address: false } } };
  const ctx: PageContext = { ...page, name: words.title, pageId: "", forms: {}, pampasOrigin: null };
  const name = page.company.name.trim();
  const brand =
    page.company.logoUrl && OWN_LOGO.test(page.company.logoUrl)
      ? `<header class="gp-reader-brand"><img class="gp-logo" src="${attr(page.company.logoUrl)}" alt="${attr(name)}"></header>`
      : name
        ? `<header class="gp-reader-brand"><p class="gp-reader-company"><span class="gp-reader-initial" aria-hidden="true">${escapeHtml((name[0] ?? "").toUpperCase())}</span>${escapeHtml(name)}</p></header>`
        : "";
  return pageShell({
    doc,
    page: ctx,
    title: page.company.name ? `${words.title}, ${page.company.name}` : words.title,
    description: "",
    image: null,
    index: false,
    extraStyle: `${rulesText(NOTICE_CARD, null)}@media (max-width:${READER_CARD.phone}px){${rulesText(NOTICE_CARD_PHONE, null)}}`,
    body: `<main class="gp-reader"><section class="gp-reader-card">${brand}<h1 class="gp-reader-title">${escapeHtml(words.title)}</h1><p class="gp-reader-intro">${escapeHtml(words.body)}${opts.link ? ` <a href="${attr(opts.link.href)}">${escapeHtml(opts.link.words)}</a>` : ""}</p>${opts.form ? noticeForm(opts.form) : ""}</section></main>`,
    script: false,
    frames: false,
    captchaScript: null,
    noCard: opts.noCard,
    formLeaves: opts.form !== undefined && !opts.form.closed,
  });
}

export function linkTargets(doc: Pick<PageDocument, "blocks">, labels: Record<string, string>): Array<{ id: string; words: string }> {
  return doc.blocks.map((b: PageBlock, i) => ({ id: b.id, words: `${labels[b.type] ?? b.type} (block ${i + 1})` }));
}
