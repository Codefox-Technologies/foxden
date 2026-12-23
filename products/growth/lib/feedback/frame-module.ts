import { DEN } from "@codefox/shared/email/brand-tokens.ts";
import { rgba } from "@/lib/revenue/card";
import { SURVEY_CARD_CSS } from "./card-markup";

/**
 * A pinned module of its own, so the survey module keeps its bytes. On a phone Start is a plain link in a new tab,
 * and so is the dialog's content when the page's Content-Security-Policy refuses the frame. The form's address
 * carries `gw` and, for a person the company knows, `gk`.
 * Nothing is kept in the browser but the date the "again" rule reads, and only after remembering was allowed. It
 * names no product: it lives on customers' sites.
 */
const FRAME_CSS = [
  SURVEY_CARD_CSS,
  "dialog{box-sizing:border-box;width:min(760px,94vw);max-height:92vh;padding:16px;border:1px solid var(--line);border-radius:12px;background:var(--surface);color:var(--ink)}",
  `dialog::backdrop{background:${rgba(DEN.ink, 0.45)}}`,
  "iframe{display:block;width:100%;height:min(640px,80vh);border:0;margin-top:8px}",
  "dialog .x{top:4px;right:4px}",
].join("");

export const FRAME_SCRIPT = `(function(W,D){var S=W.SiteSignup;S&&S.module&&S.module("frame",function(A){var wd=A.C().words.survey||{},E=A.E;
function at(e,o){for(var k in o)e.setAttribute(k,o[k]);return e}
function ap(p,c){p.appendChild(c);return c}
return function(s,K){var h=D.createElement("signup-survey"),rt=h.attachShadow({mode:"open"}),w=A.wide(),st=0,cs=0,lf=D.activeElement,dg,fr,
g=K&&K.frames&&K.frames[s.key],u=s.pf+(g?"&gk="+encodeURIComponent(g):""),
sv=at(E("div",w?"sv":"sv bar"),{role:"dialog","aria-modal":"false","aria-labelledby":"q"}),x=at(E("button","x","\\u00d7"),{type:"button","aria-label":wd.close}),
r,go,no;
ap(rt,E("style",null,${JSON.stringify(FRAME_CSS)}));A.paint(sv);ap(sv,x);ap(sv,E("h2","q",s.q)).id="q";ap(sv,E("p",null,wd.longer));r=ap(sv,E("div"));
go=ap(r,E(w?"button":"a","b",wd.start));no=at(ap(r,E("button","sk",wd.notNow)),{type:"button"});
if(w)go.type="button";else at(go,{href:u,target:"_blank",rel:"noopener"});
function tab(p){var a=at(ap(p,E("a","b",wd.newTab)),{href:u,target:"_blank",rel:"noopener"});return a}
function cls(){if(!h.isConnected)return;D.removeEventListener("securitypolicyviolation",pv);h.remove();A.free();try{A.ok()&&W.localStorage.setItem("signup-"+A.key+"-"+s.key,(st?"a":"")+new Date().toISOString())}catch(e){}if(dg&&lf&&lf.focus)lf.focus()}
function pv(e){if(!/^(frame|child)-src/.test(e.effectiveDirective||e.violatedDirective||""))return;cs=1;if(fr&&fr.isConnected){tab(fr.parentNode).focus();fr.remove()}}
D.addEventListener("securitypolicyviolation",pv);
go.onclick=function(e){if(!st)A.seen("survey_started",s.key);st=1;if(!w)return cls();e.preventDefault();
dg=at(ap(rt,E("dialog")),{"aria-labelledby":"fq"});A.paint(dg);var c=at(ap(dg,E("button","x","\\u00d7")),{type:"button","aria-label":wd.close}),t=at(ap(dg,E("h2","q",s.q)),{id:"fq",tabindex:"-1"});
if(cs)tab(dg);else fr=at(ap(dg,E("iframe")),{src:u,title:s.q,referrerpolicy:"no-referrer",sandbox:"allow-scripts allow-forms allow-same-origin allow-popups"});
sv.hidden=1;c.onclick=function(){dg.close()};dg.onclose=cls;dg.showModal();t.focus()};
x.onclick=no.onclick=cls;sv.addEventListener("keydown",function(e){if(e.key==="Escape")cls()});ap(rt,sv);ap(D.body,h);A.seen("survey_shown",s.key)}})})(window,document);
`;

export const frameModule = { name: "frame", text: FRAME_SCRIPT, config: () => null } as const;
