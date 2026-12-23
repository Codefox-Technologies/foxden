import { DEN } from "@codefox/shared/email/brand-tokens.ts";
import { rgba } from "@/lib/revenue/card";
import type { SiteModule } from "./loader";

/**
 * It never opens in the first 5 seconds, while the page has an open dialog, a modal or the consent card up, on a path
 * its rules leave out, twice in a visit, or on a visit a survey already asked (`api.turn`). Remembering stays the
 * loader's, where a banner's yes or no arrives before this module has loaded.
 */

const POPUP_CSS = [
  `.ov{all:initial;position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:16px;background:${rgba(DEN.ink, 0.5)};font-family:inherit}`,
  `.dg{position:relative;box-sizing:border-box;width:100%;max-width:520px;max-height:calc(100vh - 32px);overflow:auto;padding:28px;border-radius:12px;background:var(--surface);color:var(--ink);font-size:16px;line-height:1.5;text-align:left;box-shadow:0 24px 64px ${rgba(DEN.ink, 0.3)}}`,
  `.bar{all:initial;position:fixed;left:0;right:0;bottom:0;z-index:2147483646;box-sizing:border-box;max-height:40vh;overflow:auto;background:var(--surface);color:var(--ink);font-family:inherit;font-size:16px;line-height:1.5;border-top:1px solid var(--line);box-shadow:0 -8px 32px ${rgba(DEN.ink, 0.2)}}`,
  ".bi{position:relative;box-sizing:border-box;padding:12px 16px;text-align:left}",
  ".bi .t{font-size:1.125em;margin:4px 0}",
  // It takes focus without a ring: it is read, not pressed.
  ".dg>.t,.bi>.t,.dg>.i,.bi>.i{padding-right:44px}",
  ".bi .i{margin:0 0 12px}",
  ".pi{display:block;width:100%;height:auto;border-radius:8px;margin:0 0 16px}",
  ".x{position:absolute;top:8px;right:8px;width:44px;height:44px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--muted);font:inherit;font-size:28px;line-height:1;cursor:pointer}",
  ".no{display:block;min-height:44px;margin:8px 0 0;padding:10px 0;border:0;background:transparent;color:var(--muted);font:inherit;font-size:15px;text-decoration:underline;cursor:pointer}",
  "@media (prefers-reduced-motion:no-preference){.dg{animation:wi .2s ease-out}.bar{animation:wu .2s ease-out}}",
  "@keyframes wi{from{opacity:0;transform:translateY(8px)}}",
  "@keyframes wu{from{transform:translateY(100%)}}",
].join("");

export const POPUP_SCRIPT = `(function(W,D){var S=W.SiteSignup;S&&S.module&&S.module("popup",function(A,c){if(!c)return;
var C=A.C(),E=A.E,t0=A.t0,CSS=A.CSS+${JSON.stringify(POPUP_CSS)};
function here(c){var p=location.pathname,l=c.paths||[],m=0;for(var i=0;i<l.length;i++)if(p.indexOf(l[i])===0)m=1;return c.where==="only"?m:c.where==="except"?!m:1}
function auto(again){if(A.on()||A.got(c.days)||(c.devices==="wide"&&!A.wide())||!here(c))return;
if(Date.now()-t0<5e3||A.busy()){if(again)setTimeout(function(){auto(again)},1e3);return}pop()}
function pop(from){var p=A.find(c.kind,c.key),pw=C.words.popup||{};if(A.on()||!p)return;
var w=A.wide(),back=from||D.activeElement,el=D.createElement("signup-popup"),root=el.attachShadow({mode:"open"}),st=E("style"),
ov=E("div",w?"ov":"bar"),dg=E("div",w?"dg":"bi"),h=E("h2","t",c.heading),x=E("button","x","\\u00d7"),no=E("button","no",pw.decline),body=E("div"),op,gone=0,
me={heading:c.heading,done:function(){A.keep("done",c.days)}};
st.textContent=CSS;root.appendChild(st);A.paint(ov);h.id="pop-h";h.tabIndex=-1;x.type=no.type="button";x.setAttribute("aria-label",pw.close);
dg.setAttribute("role",w?"dialog":"region");if(w)dg.setAttribute("aria-modal","true");dg.setAttribute("aria-labelledby",h.id);
dg.appendChild(x);A.pic(dg,c.image,c.imageSize,"pi");dg.appendChild(h);if(c.line)dg.appendChild(E("p","i",c.line));
if(w){dg.appendChild(body);A.piece(body,p,"popup",me)}
else{op=E("button","b",p.button);op.type="button";op.setAttribute("aria-expanded","false");body.hidden=true;dg.appendChild(op);dg.appendChild(body);
op.onclick=function(){op.hidden=true;body.hidden=false;op.setAttribute("aria-expanded","true");A.piece(body,p,"popup",me)}}
dg.appendChild(no);ov.appendChild(dg);root.appendChild(ov);
function shut(){if(gone)return;gone=1;A.free();D.removeEventListener("keydown",key,true);el.remove();A.keep("closed",c.days);A.seen("closed",c.key);if(w&&back&&back.focus)back.focus()}
function key(e){var a=root.activeElement;if(e.key==="Escape"&&(w||a)){e.stopPropagation();shut()}
else if(e.key==="Tab"&&w){if(!e.shiftKey&&a===no){e.preventDefault();x.focus()}else if(e.shiftKey&&(a===x||a===h||!a)){e.preventDefault();no.focus()}}}
x.onclick=no.onclick=shut;if(w)ov.onclick=function(e){if(e.target===ov)shut()};
D.addEventListener("keydown",key,true);D.body.appendChild(el);A.turn(1);A.keep("shown",0);A.seen("shown",c.key);if(w)h.focus()}
D.addEventListener("click",function(e){var t=e.target,b=t&&t.closest&&t.closest("[data-signup-open]");if(b&&!A.on()){e.preventDefault();pop(b)}});
if(c.opens==="delay")setTimeout(function(){auto(1)},c.seconds*1e3);
else if(c.opens==="scroll"){var on=function(){var m=D.documentElement.scrollHeight-W.innerHeight;if(m>0&&W.scrollY/m*100>=c.percent){W.removeEventListener("scroll",on);auto(1)}};W.addEventListener("scroll",on,{passive:true})}
else if(c.opens==="exit")D.addEventListener("mouseout",function(e){if(!e.relatedTarget&&e.clientY<=0&&A.wide())auto(0)});return 1})})(window,document);
`;

export const popupModule: SiteModule = { name: "popup", text: POPUP_SCRIPT, config: () => null };
