import { createHash } from "node:crypto";
import { CAPTCHA_FIELD, CAPTCHA_SCRIPT } from "@/lib/forms/captcha-public";
import { CLICK_PARAMS } from "@/lib/paid/clicks";
import { eventsModule } from "@/lib/analytics/events-module";
import { askModule, trackModule } from "@/lib/revenue/module";
import { surveyModule } from "@/lib/feedback/survey-module";
import { frameModule } from "@/lib/feedback/frame-module";
import { popupModule } from "./popup-script";

/**
 * The one script on a company's own website: fixed text, pinned by the sha384 every company pastes, and served
 * unchanged while any site may still carry it. A change to what this text DOES is `/w/2.js`, which each company
 * pastes again.
 * Everything a company changes arrives as data, answered only to the site's own origins. A form's frame is believed
 * only at the address the configuration names, for the two kinds of message it names. A guide's words are set as
 * text, and a tick an area asks is never ticked. `/seen` carries nothing about the visitor.
 * It sets no cookie and keeps only the pop-up's one note (the `remembering` markers, nowhere else in this text).
 * `allowRemembering(false)` deletes it and every survey's date; with `afterYes` the date waits for a yes.
 * `remember(v)` counts only while the page has not called `allowRemembering`: the company's banner speaks last.
 * One thing asks a visit: `api.turn()` is taken only while nothing is open and nothing asked this visit. A visitor's
 * own press takes it whenever nothing is open.
 */

export interface SiteModule {
  readonly name: string;
  readonly text: string;
  config(origin: string): Promise<unknown> | unknown;
  /** False for a module another module pins and asks for (`api.load(name, [address, integrity])`), not the loader. */
  readonly inLoader?: boolean;
}

/**
 * Each one's hash is part of the loader's text (`events`' part of `track`'s), so a change to any changes the loader's
 * pinned hash. Actions called before the module ran wait in `SiteSignup.e`, apart from `q`, which `track` empties as
 * it replays it.
 */
export const SITE_MODULES: readonly SiteModule[] = [trackModule, askModule, popupModule, surveyModule, frameModule, eventsModule];

export const LOADER_VERSION = 1;
export const LOADER_PATH = `/w/${LOADER_VERSION}.js`;

/** `lib/forms/show.ts` reads them. */
const CAMPAIGN_TAGS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

export const sri = (text: string): string => `sha384-${createHash("sha384").update(text, "utf8").digest("base64")}`;

/** A module's file under `/w/m/`: its name and the first 12 hex of its sha256, so a changed text is a new address. */
export const moduleFile = (m: Pick<SiteModule, "name" | "text">): string => `${m.name}.${sha256Hex(m.text).slice(0, 12)}.js`;

const CSS = [
  ":host{display:block}",
  ".w{all:initial;display:block;box-sizing:border-box;font-family:inherit;font-size:16px;line-height:1.5;color:var(--ink);background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:24px;max-width:560px;text-align:left;overflow:hidden}",
  ".w *{box-sizing:border-box}",
  ".c{display:block;width:calc(100% + 48px);max-width:none;height:auto;margin:-24px -24px 20px}",
  ".t{font:inherit;font-size:1.375em;font-weight:700;line-height:1.25;margin:0 0 8px}",
  ".i{margin:0 0 16px;color:var(--muted)}",
  ".f{display:grid;gap:16px;margin:0}",
  ".fl{display:grid;gap:6px;margin:0;padding:0;border:0;min-width:0}",
  ".l,legend{font-weight:600;font-size:15px;padding:0}",
  ".o{font-weight:400;color:var(--muted)}",
  ".in{font:inherit;font-size:16px;min-height:44px;width:100%;margin:0;padding:10px 12px;border:1px solid var(--field);border-radius:8px;background:var(--surface);color:var(--ink)}",
  ".in[aria-invalid=true]{border-color:var(--error)}",
  ".ch{display:flex;gap:10px;align-items:flex-start;min-height:44px;padding:10px 0;cursor:pointer}",
  ".ch input{width:20px;height:20px;margin:2px 0 0;flex:none;accent-color:var(--accent)}",
  ".er,.n{margin:0;color:var(--error);font-size:14px}",
  ".way,.fine{margin:0;color:var(--muted);font-size:14px}",
  ".fine a{color:inherit;text-decoration:underline}",
  ".b{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 20px;border:0;border-radius:8px;background:var(--accent);color:var(--on);font:inherit;font-weight:600;font-size:16px;line-height:1.25;cursor:pointer;text-decoration:none;justify-self:start}",
  ".b[disabled]{opacity:.6;cursor:progress}",
  ".trap{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}",
  ".a h3{font:inherit;font-size:1.125em;font-weight:700;margin:0 0 6px}",
  ".a p{margin:0 0 12px}",
  ".a>:last-child{margin-bottom:0}",
  ".a:focus{outline:none}",
  ":focus-visible{outline:2px solid var(--focus);outline-offset:2px}",
  "[hidden]{display:none!important}",
  // A heading takes focus without a ring: it is read, not pressed.
  ".t:focus{outline:none}",
  ".pp{border:0;padding:0;background:none;max-width:none;overflow:visible}",
  ".fr{display:block;width:100%;height:480px;border:0}",
  ".wl{all:initial;display:block;font-family:inherit;font-size:16px;line-height:1.5;color:var(--ink)}",
  ".wg{display:grid;gap:16px;margin:16px 0 0;padding:0;list-style:none}",
  ".g{grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr))}",
  ".wi{padding:20px;border:1px solid var(--line);border-radius:12px;background:var(--surface)}",
  ".wi blockquote{margin:0 0 12px}.wi p{margin:0;font-weight:600;color:var(--muted)}",
].join("");

export function loaderSource(modules: readonly SiteModule[] = SITE_MODULES): string {
  const pinned = Object.fromEntries(modules.filter((m) => m.inLoader !== false).map((m) => [m.name, [`/w/m/${moduleFile(m)}`, sri(m.text)]]));
  const captcha = Object.fromEntries((Object.keys(CAPTCHA_SCRIPT) as Array<keyof typeof CAPTCHA_SCRIPT>).map((p) => [p, [CAPTCHA_SCRIPT[p], CAPTCHA_FIELD[p]]]));
  return `(function(W,D){"use strict";
var T=D.currentScript,K=(T&&T.getAttribute("data-site"))||"",B;
if(!/^[a-z0-9]{6,20}$/.test(K))return;
try{B=new URL(T.src).origin}catch(e){return}
var S=W.SiteSignup=W.SiteSignup||{};
if(S.v)return;S.v=1;
var X=T.getAttribute("data-consent")==="external",MODS=${JSON.stringify(pinned)},CAP=${JSON.stringify(captcha)},CK=${JSON.stringify([...CLICK_PARAMS, ...CAMPAIGN_TAGS])},CSS=${JSON.stringify(CSS)},
P={},C=null,n=0,drawn=new WeakSet(),soon=0,capped={},capq={},rem=true,said=false,IMG=/^\\/api\\/public\\/images\\/[0-9a-f]{32}\\.(png|jpg|gif)$/;
/* remembering: begin */
var RK="signup-"+K,M="";
function ss(){try{return W.sessionStorage}catch(e){return null}}
function ls(){try{return W.localStorage}catch(e){return null}}
function got(d){if(M)return 1;try{var s=ss(),l,t;if(s&&s.getItem(RK))return 1;if(rem&&d>0){l=ls();t=l&&Date.parse(l.getItem(RK));if(t&&Date.now()-t<d*864e5)return 1}}catch(e){}return 0}
function day(){try{var l=ls();l&&l.setItem(RK,new Date().toISOString())}catch(e){}}
function keep(v,d){if(M!=="done")M=v;try{var s=ss();s&&s.setItem(RK,M)}catch(e){}if(rem&&d>0&&M!=="shown")day()}
function asked(p){if(!said&&p&&p.afterYes)rem=false}
function ar(v){rem=v===true;if(!rem){try{var l=ls();if(l){l.removeItem(RK);for(var i=l.length||0;i--;){var k=l.key(i);if(k&&!k.indexOf(RK+"-"))l.removeItem(k)}}}catch(e){}}else if(C&&C.popup&&C.popup.days>0&&M&&M!=="shown")day()}
S.allowRemembering=function(v){said=true;ar(v)};
var pre=S.q||[];for(var i=0;i<pre.length;i++){var a=pre[i];if(a&&a[0]==="allowRemembering"){S.allowRemembering(a[1]);pre.splice(i--,1)}else if(a&&a[0]==="consent")S.allowRemembering(a[1]===true)}
/* remembering: end */
function stub(m){S[m]=function(){(S.q=S.q||[]).push([m].concat([].slice.call(arguments)))}}
stub("consent");stub("choices");stub("event");
function own(){S.consent=function(v){S.allowRemembering(v===true)};S.choices=function(){};var l=S.q||[];S.q=[];for(var i=0;i<l.length;i++){var f=l[i]&&S[l[i][0]];if(typeof f==="function")f.apply(S,l[i].slice(1))}}
var FL=[],O=0,t0=Date.now(),MD={track:"tracking",events:"tracking",survey:"surveys",popup:"popup"},
api={base:B,key:K,external:X,load:load,fields:function(g){FL.push(g)},remember:function(v){said||ar(v)},turn:turn,free:function(){O=0},on:function(){return O},ok:function(){return said&&rem},C:function(){return C},t0:t0,CSS:CSS,E:E,paint:paint,pic:pic,piece:piece,find:find,seen:seen,keep:keep,got:got,wide:wide,busy:busy};
S.module=function(m,f){var p=P[m];if(!p||p.ran||typeof f!=="function"||D.currentScript!==p.el)return;p.ran=1;p.fn=f;var v=null;try{v=f(api,C&&MD[m]?C[MD[m]]:null)}catch(e){}p.ok(v)};
function load(m,x){var p=P[m];if(p)return p.pr;p=P[m]={};p.pr=new Promise(function(ok){p.ok=ok});x=x||MODS[m];
if(!x){p.ran=1;p.ok(null);return p.pr}
var s=p.el=D.createElement("script");s.src=B+x[0];s.integrity=x[1];s.crossOrigin="anonymous";s.async=true;
s.onload=s.onerror=function(){if(!p.ran){p.ran=1;p.ok(null)}};(D.head||D.documentElement).appendChild(s);return p.pr}
function seen(e,k){try{fetch(B+"/api/public/sites/"+K+"/seen",{method:"POST",body:JSON.stringify({e:e,p:k}),keepalive:true,credentials:"omit"}).catch(function(){})}catch(x){}}
function E(t,c,x){var e=D.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=String(x);return e}
function clear(e){while(e.firstChild)e.removeChild(e.firstChild)}
function paint(e){var c=C.colours||{};for(var k in c)if(typeof c[k]==="string"&&/^#[0-9a-fA-F]{6}$/.test(c[k]))e.style.setProperty("--"+k,c[k])}
function captcha(host,f,p){var q=CAP[p.captcha.provider];if(!q||typeof p.captcha.siteKey!=="string")return null;var d=D.createElement("div");d.slot="c";host.appendChild(d);var sl=D.createElement("slot");sl.name="c";f.appendChild(sl);
var a=p.captcha.provider==="turnstile"?"turnstile":"hcaptcha",k=p.captcha.siteKey,go=function(){var x=W[a];if(x&&typeof x.render==="function"&&!d.firstChild)x.render(d,{sitekey:k})};
if(W[a])go();else{(capq[q[0]]=capq[q[0]]||[]).push(go);if(!capped[q[0]]){capped[q[0]]=1;var s=D.createElement("script");s.src=q[0]+"?render=explicit";s.async=true;s.onload=function(){var l=capq[q[0]]||[];capq[q[0]]=[];for(var i=0;i<l.length;i++)l[i]()};(D.head||D.documentElement).appendChild(s)}}return q[1]}
function pic(el,src,z,c){if(!src||!IMG.test(src))return;var im=E("img",c);if(z&&z[0]>0&&z[1]>0){im.width=z[0];im.height=z[1]}im.src=B+src;im.alt="";el.appendChild(im)}
function piece(host,p,via,pop){var root;try{root=host.attachShadow({mode:"open"})}catch(e){return}
var id="p"+(++n)+"-",w=C.words||{},kw=w[p.kind]||{},st=D.createElement("style");st.textContent=CSS;root.appendChild(st);
var fr=p.kind==="form"&&p.state==="open",box=E("div",pop||fr?"w pp":"w"),h;paint(box);root.appendChild(box);
if(!pop&&!fr){pic(box,p.cover,p.coverSize,"c");h=E("h2","t",p.title);h.id=id+"t";box.appendChild(h);if(p.intro)box.appendChild(E("p","i",p.intro))}
if(via==="script")seen("inline",p.key);
if(fr){frame(box,p,via,pop);return}
if(p.state!=="open"){var sh=(p.state==="archived"?kw.archived:kw.closed)||{},a0=E("div","a");a0.setAttribute("role","status");if(sh.title)a0.appendChild(E("h3",null,sh.title));a0.appendChild(E("p",null,sh.body));box.appendChild(a0);return}
var f=E("form","f"),errs={},btn=E("button","b",p.button),note=E("p","n"),ans=E("div","a"),token=null;
f.noValidate=true;if(pop)f.setAttribute("aria-label",pop.heading);else f.setAttribute("aria-labelledby",h.id);box.appendChild(f);
function slot(name,input){var er=E("p","er");er.id=id+name+"-e";er.hidden=true;input.setAttribute("aria-describedby",er.id);errs[name]={e:er,i:input};return er}
function text(name,label,type,auto,req,max){var d=E("div","fl"),l=E("label","l",label),i=E("input","in");l.htmlFor=i.id=id+name;
if(!req){l.appendChild(D.createTextNode(" "));l.appendChild(E("span","o",w.optional))}
i.name=name;i.type=type;i.autocomplete=auto;i.maxLength=max;if(req)i.required=true;if(type==="email")i.inputMode="email";
d.appendChild(l);d.appendChild(i);d.appendChild(slot(name,i));f.appendChild(d);return i}
function check(name,value,label,req,on){var l=E("label","ch"),i=D.createElement("input");i.type="checkbox";i.name=name;i.value=value;i.checked=!!on;if(req)i.required=true;l.appendChild(i);l.appendChild(E("span",null,label));return{l:l,i:i}}
function hidden(name,value){var i=D.createElement("input");i.type="hidden";i.name=name;i.value=value==null?"":String(value);f.appendChild(i)}
hidden("started",p.started);
var email=text("email",w.email,"email","email",true,254),fs=p.fields||[];
for(var j=0;j<fs.length;j++)text(fs[j].name,fs[j].label,"text",fs[j].auto||"off",!!fs[j].required,200);
var qs=p.questions||[];for(var qi=0;qi<qs.length;qi++){var qd=E("div","fl"),qh=qs[qi].hidden||[];for(var qj=0;qj<qh.length;qj++)hidden(qh[qj].name,qh[qj].value);qd.appendChild(check(qs[qi].name,qs[qi].value,qs[qi].label,false,false).l);f.appendChild(qd)}
if(p.box){var bd=E("div","fl");bd.appendChild(check("join","yes",p.box,false,false).l);f.appendChild(bd)}
var trap=E("div","trap"),tl=E("label",null,w.trap),ti=D.createElement("input");trap.setAttribute("aria-hidden","true");ti.type="text";ti.name=p.honeypot;ti.tabIndex=-1;ti.autocomplete="off";tl.appendChild(ti);trap.appendChild(tl);f.appendChild(trap);
if(p.captcha)token=captcha(host,f,p);
if(p.way)f.appendChild(E("p","way",p.way));
if(p.also)f.appendChild(E("p","way",p.also));
note.setAttribute("role","alert");note.hidden=true;f.appendChild(note);
btn.type="submit";f.appendChild(btn);
var fine=E("p","fine");if(p.foot)fine.appendChild(D.createTextNode(p.foot+" "));
if(typeof C.privacy==="string"&&/^https:\\/\\//.test(C.privacy)){var pl=E("a",null,w.privacy);pl.href=C.privacy;pl.target="_blank";pl.rel="noopener";fine.appendChild(pl)}
if(fine.firstChild)f.appendChild(fine);
ans.setAttribute("role","status");ans.setAttribute("aria-live","polite");ans.tabIndex=-1;ans.hidden=true;box.appendChild(ans);
function shut(old){var s=(old?kw.archived:kw.closed)||{};f.hidden=true;clear(ans);if(s.title)ans.appendChild(E("h3",null,s.title));ans.appendChild(E("p",null,s.body));ans.hidden=false;ans.focus()}
function done(b){f.hidden=true;clear(ans);
ans.appendChild(E("h3",null,kw.doneTitle));if(p.after)ans.appendChild(E("p",null,p.after));var v=b.download;if(typeof v==="string"&&/^\\/d\\/[A-Za-z0-9._~-]{20,400}$/.test(v)){var dl=E("a","b",kw.downloadNow);dl.href=B+v;dl.target="_blank";dl.rel="noopener";ans.appendChild(dl)}
ans.hidden=false;ans.focus();if(pop)pop.done()}
f.addEventListener("submit",function(ev){ev.preventDefault();if(btn.disabled)return;
for(var k in errs){errs[k].e.hidden=true;errs[k].e.textContent="";errs[k].i.removeAttribute("aria-invalid")}
note.hidden=true;btn.disabled=true;btn.setAttribute("aria-busy","true");
var body=new URLSearchParams(),els=f.elements;
for(var i=0;i<els.length;i++){var x=els[i];if(!x.name||x.disabled||((x.type==="checkbox"||x.type==="radio")&&!x.checked))continue;body.append(x.name,x.value)}
if(token){var tk=host.querySelector('[name="'+token+'"]');if(tk)body.set(token,tk.value)}
body.set("via",via);
if(p.box||p.also){var q=new URLSearchParams(location.search);for(var ci=0;ci<${CLICK_PARAMS.length};ci++){var cv=q.get(CK[ci]);if(cv)body.set("ads_"+CK[ci],cv)}var fo=more();for(var fk in fo)body.set(fk,fo[fk])}
fetch(B+"/api/public/guides/"+encodeURIComponent(p.key),{method:"POST",body:body,headers:{accept:"application/json"},credentials:"omit"})
.then(function(r){return r.json().catch(function(){return{}})})
.then(function(b){btn.disabled=false;btn.removeAttribute("aria-busy");var s=b&&b.state;
if(s==="done")done(b);
else if(s==="invalid"){var es=b.errors||{},to=null;for(var k2 in es){var q=errs[k2];if(q&&typeof es[k2]==="string"){q.e.textContent=es[k2];q.e.hidden=false;q.i.setAttribute("aria-invalid","true");if(!to)to=q.i}}if(to)to.focus()}
else if(s==="captcha"||s==="too_many"){note.textContent=s==="captcha"?kw.captcha:kw.tooMany;note.hidden=false}
else shut(s==="archived")})
.catch(function(){btn.disabled=false;btn.removeAttribute("aria-busy");shut(false)})})}
function more(){var o={};for(var i=0;i<FL.length;i++)try{var m=FL[i]()||{};for(var k in m)o[k]=m[k]}catch(e){}return o}
function frame(box,p,via,pop){var q=new URLSearchParams(location.search),u=new URLSearchParams(),l=CK.concat(p.keep||[]),k=q.get("gk"),v=more()._gv,fr=D.createElement("iframe");
for(var i=0;i<l.length;i++){var x=q.get(l[i]);if(x)u.set(l[i],x.slice(0,200))}
u.set("site",K);u.set("via",via);if(/^[A-Za-z0-9]{22}$/.test(k||""))u.set("k",k);if(v)u.set("v",v);
fr.className="fr";fr.title=p.title;fr.src=B+"/api/public/forms/"+encodeURIComponent(p.key)+"/show?"+u;box.appendChild(fr);
W.addEventListener("message",function(e){var d=e.data,F=C.frames;if(e.source!==fr.contentWindow||!F||e.origin!==F.from||!d||d.v!==1)return;
if(d.type===F.height&&d.height>=0&&d.height<=2e4)fr.style.height=Math.ceil(d.height)+"px";else if(d.type===F.sent&&pop)pop.done()})}
function find(kind,key){var l=C.pieces||[];for(var i=0;i<l.length;i++)if(l[i]&&l[i].kind===kind&&l[i].key===key)return l[i];return null}
function wall(host,w){var root;try{root=host.attachShadow({mode:"open"})}catch(e){return}var st=E("style",null,CSS),b=E("section","wl"),l=E("ul",w.layout==="list"?"wg":"wg g"),it=w.items;root.appendChild(st);paint(b);
if(w.heading)b.appendChild(E("h2","t",w.heading));for(var i=0;i<it.length;i++){var li=E("li","wi");li.appendChild(E("blockquote",null,it[i].words));li.appendChild(E("p",null,it[i].name));l.appendChild(li)}
b.appendChild(l);root.appendChild(b);seen("inline",w.key)}
function scan(){var ks=[["form","data-signup-form"],["guide","data-signup-guide"]];for(var k=0;k<ks.length;k++){var els=D.querySelectorAll("["+ks[k][1]+"]");
for(var i=0;i<els.length;i++){var el=els[i];if(drawn.has(el))continue;var p=find(ks[k][0],el.getAttribute(ks[k][1]));if(p){drawn.add(el);piece(el,p,"script")}}}
var ws=C.walls||[],we=D.querySelectorAll("[data-signup-testimonials]");for(var j=0;j<we.length;j++)for(var q=0;q<ws.length;q++)if(!drawn.has(we[j])&&ws[q].key===we[j].getAttribute("data-signup-testimonials")&&ws[q].items.length){drawn.add(we[j]);wall(we[j],ws[q])}}
function later(){if(!soon){soon=1;setTimeout(function(){soon=0;scan()},50)}}
function wide(){return!W.matchMedia||W.matchMedia("(min-width:720px)").matches}
function busy(){return!!D.querySelector('dialog[open],[aria-modal="true"],#gx-card')}
function turn(p){if(O||!p&&(busy()||got(0)))return 0;O=1;if(!p)keep("asked",0);return 1}
function idle(f){var g=function(){W.requestIdleCallback?W.requestIdleCallback(f,{timeout:3e3}):setTimeout(f,1)};D.readyState==="complete"?g():W.addEventListener("load",g)}
fetch(B+"/api/public/sites/"+K,{credentials:"omit"}).then(function(r){return r.ok?r.json():null}).then(function(c){
if(!c||typeof c!=="object"){own();return}C=c;asked(c.popup);scan();if(c.popup&&C.words)load("popup");if(c.surveys&&c.surveys.length)idle(function(){load("survey")});
if(typeof MutationObserver==="function")new MutationObserver(later).observe(D.documentElement,{childList:true,subtree:true});
if(c.tracking)load("track").then(function(v){v||own()});else own()}).catch(function(){own()});
})(window,document);
`;
}

export const LOADER_TEXT = loaderSource();

/**
 * The loader's integrity as every company pasted it. Never change it to match a changed loader once a company has
 * pasted it: a changed loader is `/w/2.js`.
 */
export const LOADER_INTEGRITY = "sha384-cGGJny6bkoNsvrbKW+rppEJcflrgeh4/7HN7tPc7y0yVFVXVuRz80/E+zDpdOJ0X";

export function snippet(baseUrl: string, key: string): string {
  return `<script src="${baseUrl.replace(/\/+$/, "")}${LOADER_PATH}" integrity="${LOADER_INTEGRITY}" crossorigin="anonymous" data-site="${key}" async></script>`;
}

export function placeholder(kind: "form" | "guide", key: string): string {
  return `<div data-signup-${kind}="${key}" style="min-height:${kind === "guide" ? 560 : 480}px"></div>`;
}
