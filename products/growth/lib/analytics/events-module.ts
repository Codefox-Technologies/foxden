import { createHash } from "node:crypto";

/**
 * It sends by `track`'s own rule, checked at each send: never for an automated browser, never after a no (`_gc=0`),
 * never before a yes in a region asked first; a visitor id (`_gv`) goes only where `track` attaches one. It reads no
 * field's value and no element's text, and keeps nothing in the browser. Outbound links send the host alone. Budget:
 * 2,048 bytes gzipped.
 */
export const EVENTS_SCRIPT = `(function(W,D){var S=W.SiteSignup;S&&S.module&&S.module("events",function(A,d){var c=d&&d.events;if(!c||W.__ge)return;W.__ge=1;A=A||{};
var N=navigator,L=location,H=history,F="addEventListener",B=(A.base||"")+d.collect,au=c.auto||[],
I=function(l,x){return~l.indexOf("|"+x+"|")},C=function(n){var m=D.cookie.match("(?:^|; )"+n+"=([^;]*)");return m&&m[1]},z;
if(N.webdriver){S.event=function(){};S.e=[];return}try{z=Intl.DateTimeFormat().resolvedOptions().timeZone}catch(e){}
var g=!z||I(d.zones.none,z.split("/")[0])?"unknown":I(d.zones.eu,z)?"eu":I(d.zones.uk,z)?"uk":"elsewhere",
ask=d.rules[g]=="ask",gpc=d.gpc&&N.globalPrivacyControl===!0,rem=d.mode=="remember"&&!gpc,T=rem&&d.notice&&!ask&&!A.external,
P=function(o){var x=C("_gc"),v;if(x=="0"||x!="1"&&ask)return;o.s=d.site;o.z=g;o.h=L.hostname;o.p=(o.p||L.pathname).slice(0,300);if(d.page)o.g=d.page;
if(rem&&(x=="1"||T&&(!x||x=="3"))&&(v=C("_gv")))o.v=v;o=JSON.stringify(o);if(o.length<2048)N.sendBeacon&&N.sendBeacon(B,o)||fetch(B,{method:"POST",body:o,keepalive:!0}).catch(Boolean)},
ev=function(n,p,m){if(typeof n!="string"||!n.trim())return;var o={t:"e",n:n.slice(0,60)},k=0;if(p&&typeof p=="object"){o.o={};for(var y in p)if(k++<5)o.o[y]=p[y]}
if(m&&typeof m=="object")o.m=[m.value,m.currency];P(o)},on=function(k){return au.indexOf(k)>=0};
var q=S.q||[];S.q=q.filter(function(a){return a[0]!="event"});S.event=c.named?ev:function(){};
if(c.named){(S.e||[]).forEach(function(a){ev.apply(0,a)});q.forEach(function(a){a[0]=="event"&&ev.apply(0,a.slice(1))})}S.e=[];
D[F]("click",function(e){var t=e.target,a,u,o={},x;if(!t||!t.closest)return;
if(c.named&&(a=t.closest("[data-signup-event]"))){[].forEach.call(a.attributes,function(r){var m=r.name.match(/^data-signup-event-([a-z0-9_]{1,40})$/);if(m)o[m[1]]=r.value.slice(0,100)});ev(a.getAttribute("data-signup-event"),o)}
if(!(a=t.closest("a[href]")))return;try{u=new URL(a.href,L.href)}catch(e){return}if(!/^https?:$/.test(u.protocol))return;
x=u.pathname.split(".").pop().toLowerCase();if(on("download")&&u.pathname.indexOf(".")>0&&(c.endings||[]).indexOf(x)>=0)ev("File download",{file:u.pathname.slice(0,100)});
else if(on("outbound")&&u.hostname!=L.hostname&&d.hosts.indexOf(u.hostname)<0)ev("Outbound link",{to:u.hostname})},!0);
on("form")&&D[F]("submit",function(e){var f=e.target;f&&f.tagName=="FORM"&&ev("Form sent",{form:(f.id||f.getAttribute("name")||"form").slice(0,100)})},!0);
on("not_found")&&D.querySelector('meta[name="signup-page"][content="not-found"]')&&ev("Not found");
if(!c.engagement)return;var cur=L.pathname,fr="",vis=0,at=D.visibilityState=="hidden"?0:Date.now(),mx=0,sent=0;
try{var r=new URL(D.referrer);if(r.hostname==L.hostname||d.hosts.indexOf(r.hostname)>=0)fr=r.pathname}catch(e){}
function sc(){var h=D.documentElement,t=Math.max(h.scrollHeight,1);mx=Math.max(mx,Math.min(10,Math.floor((W.scrollY+W.innerHeight)/t*10)))}
function out(){if(at)vis+=Date.now()-at,at=0;sc();if(!sent&&vis>0){sent=1;P({t:"g",p:cur,ms:Math.min(vis,18e5),sc:mx,fr:fr})}}
function next(){var p=L.pathname;if(p==cur)return;out();fr=cur;cur=p;vis=mx=sent=0;at=Date.now();sc()}
W[F]("scroll",sc,{passive:!0});sc();W[F]("pagehide",out);W[F]("popstate",next);
D[F]("visibilitychange",function(){D.visibilityState=="hidden"?out():at=Date.now()});
["pushState","replaceState"].forEach(function(m){var o=H[m];H[m]=function(){var r=o.apply(this,arguments);next();return r}})})})(window,document);`;

/** The loader does not pin it: `track` does, and asks for it only while the site's data has `events`. */
export const eventsModule = { name: "events", text: EVENTS_SCRIPT, config: async (_origin: string) => null, inLoader: false } as const;

export const EVENTS_PAIR: readonly [string, string] = [
  `/w/m/events.${createHash("sha256").update(EVENTS_SCRIPT, "utf8").digest("hex").slice(0, 12)}.js`,
  `sha384-${createHash("sha384").update(EVENTS_SCRIPT, "utf8").digest("base64")}`,
];
