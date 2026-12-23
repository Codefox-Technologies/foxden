import { EVENTS_PAIR } from "@/lib/analytics/events-module";
import { CARD_CSS, CARD_VARS } from "./card";
import { HOW_WE_USE } from "./words";

/**
 * Fixed text, pinned by its hash in the loader. Everything a company changes arrives as data (`trackingFor` in
 * `./module.ts`).
 * TRACK_SCRIPT removes Growth's join handle (`gr`) from the address bar whatever happens, and stops for an automated
 * browser. It counts a page only where the visitor's region rule allows (told, or a yes) and never after a no, with
 * the referrer's host only, an ad click id's kind without Global Privacy Control, and the visitor id only for a
 * remembered browser. Global Privacy Control is a no to remembering and click ids while the company's switch is on. A
 * form's `_gv` (`api.fields`) follows the same rule. It reads no screen, font, canvas or form field.
 * On a site that remembers, a visitor in a region the company tells is remembered from the first page and the card is
 * a notice with an equal No (No keeps the counting and forgets the browser; Privacy choices' No stops both). OK on
 * the notice is recorded as told (`_gc=3`), never a yes: it unlocks no click id a site reads only after a yes. A
 * site's Remember only after a yes, a region asked first, a company's own consent tool and Global Privacy Control
 * keep remembering for a yes.
 * The pop-up's own remembering (`api.remember`) hears only an explicit answer: the visitor's yes (`_gc` 1) or no (0,
 * 2), never told (none, 3), and never the cookie's under a consent tool of the company's own, whose answer it repeats
 * itself.
 * ASK_SCRIPT is a non-modal dialog that never traps focus, in a shadow root, every word set as text. Escape and Close
 * are a no for this visit.
 */

export const TRACK_SCRIPT = `(function(W,D){var S=W.SiteSignup;S&&S.module&&S.module("track",function(A,d){if(!d||W.__gt)return W.__gt;W.__gt=1;A=A||{};
var N=navigator,L=location,H=history,F="addEventListener",B=(A.base||"")+d.collect,
I=function(l,x){return~l.indexOf("|"+x+"|")},C=function(n){var m=D.cookie.match("(?:^|; )"+n+"=([^;]*)");return m&&m[1]},
P=function(o){o.s=d.site;o=JSON.stringify(o);N.sendBeacon&&N.sendBeacon(B,o)||fetch(B,{method:"POST",body:o,keepalive:!0}).catch(Boolean)},
u=new URL(L.href),j=u.searchParams.get("gr");if(j){u.searchParams.delete("gr");H.replaceState(H.state,"",u)}
if(N.webdriver)return;var z;try{z=Intl.DateTimeFormat().resolvedOptions().timeZone}catch{}
var g=!z||I(d.zones.none,z.split("/")[0])?"unknown":I(d.zones.eu,z)?"eu":I(d.zones.uk,z)?"uk":"elsewhere",
ask=d.rules[g]=="ask",gpc=d.gpc&&N.globalPrivacyControl===!0,rem=d.mode=="remember"&&!gpc,T=rem&&d.notice&&!ask&&!A.external,R=function(c){return rem&&(c=="1"||T&&(!c||c=="3"))},last,X,Z,
M=function(f){A.load&&A.load("ask").then(function(m){m&&f(m)})},show=function(a){A.external||M(function(m){m.draw(X,a)})};
function page(y){var c=C("_gc"),p=L.pathname,f=!last,q=new URL(L.href).searchParams,o={h:L.hostname,p:p.slice(0,300),z:g},r="",t;if(d.page)o.g=d.page;if(c=="0"||c!="1"&&ask||p==last&&y!==1)return;if(p==last)o.x=1;last=p;
if(f&&D.referrer)try{r=new URL(D.referrer).hostname}catch{}if(r&&d.hosts.indexOf(r)<0)o.r=r;if(f&&(!r||o.r))o.e=1;
t=d.tags.map(function(k){return(q.get("utm_"+k)||"").slice(0,99)});if(t.join(""))o.u=t;
if((c=="1"||!d.clicksAfterYes)&&!gpc)d.clicks.some(function(k){var v=q.get(k);if(v){o.k=k;if(d.keepClicks)o.ci=v.slice(0,200)}return v});
Z=Z||o;if(o.x)o.r=Z.r,o.e=Z.e,o.u=Z.u;if(R(c)&&(t=C("_gv"))){o.v=t;o.w=d.wordsVersion;if(c!="1")o.n=1;if(j)o.j=j,j=0}P(o);T&&!c&&!C("_gv")&&M(function(m){m.mark(X)})}
X={d:d,g:g,R:rem,Q:T&&C("_gc")!="2"?"notice":rem?"remember":ask?"count":0,C:C,P:P,page:page};if(!rem&&C("_gv"))D.cookie="_gv=;Path=/;Max-Age=0"+(d.cookieDomain?";Domain="+d.cookieDomain:"");
A.fields&&A.fields(function(){var v=C("_gv");return R(C("_gc"))&&v?{_gv:v}:0});S.consent=function(a){M(function(m){m.said(X,!!a)})};S.choices=show;if(!d.events)S.event=Boolean;var q=S.q||[];S.q=[];q.forEach(function(c){var f=S[c[0]];f&&f.apply(S,c.slice(1))});
D[F]("click",function(e){var t=e.target;t=t&&t.closest&&t.closest("[data-signup-choices]");if(t)e.preventDefault(),show()});
var G=C("_gc");if(G&&G!=3&&!A.external&&A.remember)A.remember(G==1);
["pushState","replaceState"].forEach(function(m){var o=H[m];H[m]=function(){var r=o.apply(this,arguments);page();return r}});
W[F]("popstate",page);W[F]("pageshow",function(e){if(e.persisted)last=0,page()});
(function go(){var x=D.prerendering;if(x||D.visibilityState=="hidden")return D[F](x?"prerenderingchange":"visibilitychange",go,{once:!0});page()})();
var s;try{s=sessionStorage.getItem("_gs")}catch{}if(X.Q&&!C("_gc")&&!A.external&&!s){var l=function(){setTimeout(show,600,1)};D.readyState=="complete"?l():W[F]("load",l,{once:!0})}d.events&&A.load&&A.load("events",${JSON.stringify(EVENTS_PAIR)});return 1})})(window,document);`;

export const ASK_SCRIPT = `(function(W,D){var S=W.SiteSignup;S&&S.module&&S.module("ask",function(A){
var V=${JSON.stringify(CARD_VARS.map(([v, k]) => [v, k]))},CSS=${JSON.stringify(CARD_CSS)},HOW=${JSON.stringify(HOW_WE_USE)},
G=function(){return Array.from(crypto.getRandomValues(new Uint8Array(22)),function(b){return"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[b%62]}).join("")},
K=function(X,n,v,a){var d=X.d;D.cookie=n+"="+v+";Path=/;SameSite=Lax;Max-Age="+a+(d.cookieDomain?";Domain="+d.cookieDomain:"")+(location.protocol=="https:"?";Secure":"")};
function said(X,a,q,u){var v=X.C("_gv"),c=a?q=="notice"?3:1:u===1&&q!="count"&&X.d.rules[X.g]!="ask"?2:0;c==3||A&&A.remember&&A.remember(!!a);if(X.C("_gc")==c&&!(a&&X.R&&!v))return;K(X,"_gc",c,X.d.age);c==3||X.P({a:a?1:0,z:X.g});if(c==2)X.Q="remember";
if(X.R){if(a)v||K(X,"_gv",G(),X.d.age);else if(v)X.P({f:v}),K(X,"_gv","",0)}c==1&&X.page(1)}
function mark(X){X.C("_gv")||(K(X,"_gv",G(),X.d.age),X.page(1))}
function draw(X,u){var q=X.Q||"count",w=X.d.words,t=q=="notice"?[w.noticeTitle,w.noticeBody,w.yesNotice]:q=="remember"?[w.rememberTitle,w.rememberBody,w.yesRemember]:[w.countTitle,w.countBody,w.yesCount],b=X.d.brand||{},o=X.d.privacy,now=X.C("_gc"),old=D.getElementById("gx-card");if(old)old.remove();
var E=function(t,c,x){var e=D.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e},host=E("div");host.id="gx-card";var R=host.attachShadow({mode:"open"}),st=E("style");st.textContent=CSS;R.appendChild(st);
var c=E("div","c");c.setAttribute("role","dialog");c.setAttribute("aria-labelledby","gt");c.setAttribute("aria-describedby","gb");V.forEach(function(p){if(b[p[1]])c.style.setProperty(p[0],b[p[1]])});
var x=E("button","x","\\u00d7");x.type="button";x.setAttribute("aria-label","Close");c.appendChild(x);
if(b.logo&&/^https:\\/\\//.test(b.logo)){var l=E("img","l");l.src=b.logo;l.alt="";c.appendChild(l)}
var h=E("p","h",t[0]);h.id="gt";c.appendChild(h);var p=E("p","p",t[1]);p.id="gb";
if(q!="count"&&o&&/^https:\\/\\//.test(o)){var a=E("a",null,HOW);a.href=o;a.target="_blank";a.rel="noopener";p.appendChild(D.createTextNode(" "));p.appendChild(a)}c.appendChild(p);
var r=E("div","r"),y=E("button","b",t[2]),n=E("button","b",w.noLabel);y.type=n.type="button";if(now&&now!="3"){y.setAttribute("aria-pressed",now=="1"?"true":"false");n.setAttribute("aria-pressed",now!="1"?"true":"false")}r.appendChild(y);r.appendChild(n);c.appendChild(r);R.appendChild(c);
function end(v){host.remove();D.removeEventListener("keydown",k,!0);if(v==null)try{sessionStorage.setItem("_gs",1)}catch{}else said(X,v,q,u)}function k(e){if(e.key=="Escape")end(null)}
x.onclick=function(){end(null)};y.onclick=function(){end(1)};n.onclick=function(){end(0)};D.addEventListener("keydown",k,!0);D.body.appendChild(host)}
return{draw:draw,said:said,mark:mark}})})(window,document);`;
