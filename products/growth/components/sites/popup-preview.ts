import { DEN } from "@codefox/shared/email/brand-tokens.ts";

/**
 * It runs the very text a company's website runs (`/w/1.js`) in a frame sandboxed to scripts only. The
 * frame answers the loader's requests itself: nothing is saved, counted or sent. It presses the page's
 * `data-signup-open` button until the pop-up's module has loaded, and never takes the focus from the
 * person typing.
 */

const rgba = (hex: string, alpha: number) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${alpha})`;
const SHADE = { strong: rgba(DEN.ink, 0.2), mid: rgba(DEN.ink, 0.13), soft: rgba(DEN.ink, 0.1), faint: rgba(DEN.ink, 0.07) };

export function popupPreviewDoc(config: unknown, loader: string, words: { page: string; button: string }): string {
  const data = JSON.stringify(config).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeText(words.page)}</title>
<style>
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:${DEN.ink};background:${DEN.surface}}
.top{display:flex;align-items:center;gap:16px;height:56px;padding:0 24px;border-bottom:1px solid ${DEN.border}}
.logo{width:110px;height:14px;border-radius:7px;background:${SHADE.strong}}
.nav{display:flex;gap:14px;margin-left:auto}.nav i{display:block;width:52px;height:10px;border-radius:5px;background:${SHADE.soft}}
main{max-width:720px;margin:0 auto;padding:40px 24px 80px}
.h{width:64%;height:28px;border-radius:8px;background:${SHADE.mid};margin:0 0 20px}
.l{height:11px;border-radius:6px;background:${SHADE.faint};margin:0 0 12px}.s{width:72%}
.card{height:180px;border-radius:12px;background:${DEN.ground};margin:28px 0}
button{font:inherit;font-size:15px;font-weight:600;min-height:44px;padding:10px 18px;border:1px solid ${SHADE.strong};border-radius:8px;background:${DEN.surface};color:${DEN.ink};cursor:pointer}
@media (max-width:719px){.nav{display:none}main{padding:28px 18px 60px}}
</style>
<script>(function(){"use strict";
var C=${data};
function shown(){var e=document.querySelector("signup-popup");return !!(e&&e.shadowRoot&&e.shadowRoot.querySelector(".dg,.bar"))}
function open(n){if(shown())return;var b=document.querySelector("[data-signup-open]");if(b)b.click();if(n<40)setTimeout(function(){open(n+1)},150)}
function json(v,s){return new Response(JSON.stringify(v),{status:s||200,headers:{"content-type":"application/json"}})}
window.fetch=function(u){u=String(u);
if(/\\/api\\/public\\/sites\\/[a-z0-9]+$/.test(u)){setTimeout(function(){open(0)},120);return Promise.resolve(json(C))}
if(/\\/seen$/.test(u))return Promise.resolve(new Response(null,{status:204}));
return Promise.resolve(json({state:"done",confirm:true}))};
HTMLElement.prototype.focus=function(){};
})();</script>
</head><body>
<div class="top" aria-hidden="true"><div class="logo"></div><div class="nav"><i></i><i></i><i></i></div></div>
<main>
<div class="h" aria-hidden="true"></div>
<div class="l" aria-hidden="true"></div><div class="l" aria-hidden="true"></div><div class="l s" aria-hidden="true"></div>
<div class="card" aria-hidden="true"></div>
<div class="l" aria-hidden="true"></div><div class="l s" aria-hidden="true"></div>
<p><button type="button" data-signup-open>${escapeText(words.button)}</button></p>
<div class="l" aria-hidden="true"></div><div class="l" aria-hidden="true"></div><div class="l s" aria-hidden="true"></div>
</main>
<script src="${escapeAttr(loader)}" data-site="preview1" async></script>
</body></html>`;
}

function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, "&quot;");
}
