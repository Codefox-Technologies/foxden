import { DEN } from "@codefox/shared/email/brand-tokens.ts";
import { escapeHtml } from "@codefox/shared/email/html.ts";
import { paletteFor } from "@/lib/design/palette";
import { HOW_WE_USE, type CardWords } from "./words";

/**
 * In the company's brand and never Growth's. One stylesheet and one shape for both places it is drawn, so what a
 * manager checks is what a visitor gets. Both answers are equal buttons, the same size and weight; nothing is
 * pre-chosen.
 */

/** The card asks to count, asks to remember, or tells a visitor they are remembered. */
export type CardQuestion = "count" | "remember" | "notice";

export interface CardLook {
  accent: string;
  ink: string;
  muted: string;
  surface: string;
  line: string;
  shade: string;
  logo: string | null;
}

export const rgba = (hex: string, alpha: number) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${alpha})`;

export function cardLook(companyAccent: string | null, logoUrl: string | null): CardLook {
  const p = paletteFor({ accent: "brand", background: "white" }, companyAccent);
  return { accent: p.accent, ink: DEN.ink, muted: DEN.muted, surface: DEN.surface, line: DEN.border, shade: rgba(DEN.ink, 0.16), logo: logoUrl && /^https:\/\/[^\s"'<>]+$/.test(logoUrl) ? logoUrl : null };
}

export const CARD_VARS = [
  ["--ga", "accent"],
  ["--gi", "ink"],
  ["--gm", "muted"],
  ["--gs", "surface"],
  ["--gl", "line"],
  ["--gh", "shade"],
] as const;

export const CARD_CSS = [
  ":host{all:initial}",
  ".c{position:fixed;z-index:2147483000;left:16px;right:16px;bottom:16px;max-width:400px;margin:0 auto;box-sizing:border-box;padding:16px 16px 14px;background:var(--gs);color:var(--gi);border:1px solid var(--gl);border-radius:14px;box-shadow:0 8px 28px var(--gh);font:14px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;text-align:left}",
  "@media (min-width:720px){.c{left:24px;right:auto;bottom:24px;margin:0}}",
  ".l{display:block;height:24px;width:auto;max-width:120px;margin:0 0 10px;object-fit:contain}",
  ".h{margin:0 32px 4px 0;font-size:16px;font-weight:700;line-height:1.3}",
  ".p{margin:0 0 12px;color:var(--gm)}",
  ".p a{color:var(--ga);text-decoration:underline;text-underline-offset:.15em}",
  ".r{display:flex;gap:8px}",
  ".b{flex:1 1 0;min-height:44px;margin:0;padding:10px 12px;border:1.5px solid var(--ga);border-radius:10px;background:var(--gs);color:var(--ga);font:inherit;font-weight:700;cursor:pointer}",
  ".b:focus-visible,.x:focus-visible{outline:2px solid var(--gi);outline-offset:2px}",
  ".x{position:absolute;top:8px;right:8px;width:32px;height:32px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--gm);font:20px/1 sans-serif;cursor:pointer}",
].join("");

export const cardStyle = (look: CardLook): string => CARD_VARS.map(([v, k]) => `${v}:${look[k]}`).join(";");

export function cardText(words: CardWords, question: CardQuestion): { title: string; body: string; yes: string; no: string } {
  if (question === "count") return { title: words.countTitle, body: words.countBody, yes: words.yesCount, no: words.noLabel };
  if (question === "notice") return { title: words.noticeTitle, body: words.noticeBody, yes: words.yesNotice, no: words.noLabel };
  return { title: words.rememberTitle, body: words.rememberBody, yes: words.yesRemember, no: words.noLabel };
}

/** The same shape the asking module builds, every word escaped. */
export function cardMarkup(words: CardWords, question: CardQuestion, look: CardLook, privacyUrl: string | null): string {
  const t = cardText(words, question);
  const how = question !== "count" && privacyUrl ? ` <a href="${escapeHtml(privacyUrl)}" target="_blank" rel="noopener">${escapeHtml(HOW_WE_USE)}</a>` : "";
  return (
    `<div class="c" role="dialog" aria-labelledby="gt" aria-describedby="gb" style="${escapeHtml(cardStyle(look))}">` +
    `<button class="x" type="button" aria-label="Close">×</button>` +
    (look.logo ? `<img class="l" src="${escapeHtml(look.logo)}" alt="">` : "") +
    `<p class="h" id="gt">${escapeHtml(t.title)}</p>` +
    `<p class="p" id="gb">${escapeHtml(t.body)}${how}</p>` +
    `<div class="r"><button class="b" type="button">${escapeHtml(t.yes)}</button><button class="b" type="button">${escapeHtml(t.no)}</button></div>` +
    `</div>`
  );
}

export function cardDocument(words: CardWords, question: CardQuestion, look: CardLook, privacyUrl: string | null): string {
  const css = CARD_CSS.replace(":host{all:initial}", "").replace("position:fixed", "position:absolute");
  const bar = (top: number, width: number, height: number) => `linear-gradient(${look.line},${look.line}) 24px ${top}px/${width}% ${height}px no-repeat`;
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(cardText(words, question).title)}</title>` +
    `<style>html,body{margin:0;height:100%;background:${look.surface}}body{position:relative;min-height:260px;background:${bar(28, 40, 12)},${bar(52, 70, 8)},${bar(68, 62, 8)},${look.surface}}${css}</style>` +
    `</head><body>${cardMarkup(words, question, look, privacyUrl)}</body></html>`
  );
}
