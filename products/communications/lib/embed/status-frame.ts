import type { LauncherAppearance } from "./types";

export type StatusInput = { slug: string; instanceOrigin: string; allowedOrigins: string[]; launcher: LauncherAppearance };

// JSON inside a <script type="application/json"> block: the only characters that can end the block are escaped.
function jsonForHtml(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/\u2028|\u2029/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
}

// The eager frame: no React, no fonts, no stylesheet. It answers hello with the launcher's appearance and polls unread.
// Origin matching mirrors originAllowed(): exact, or a leftmost "*." label matching subdomains of the same scheme and port.
// A poll belongs to a generation; sleep starts a new one, so a response that lands after sleep is dropped unread.
// 204 is "no session yet" (no credential sent) and 401 a credential that no longer works: either ends the polling.
const SCRIPT = `(function(){
var d=JSON.parse(document.getElementById("data").textContent),parent=null,token=null,timer=null,stopped=false,gen=0;
function allowed(o){if(!o||o==="null")return false;if(o===d.instanceOrigin)return true;var u;try{u=new URL(o)}catch(e){return false}if(u.origin!==o)return false;
for(var i=0;i<d.allowedOrigins.length;i++){var e=d.allowedOrigins[i];if(e===o)return true;var m=/^(https?):\\/\\/\\*\\.(.+)$/.exec(e);if(m&&m[1]+":"===u.protocol&&u.host!==m[2]&&u.host.slice(-m[2].length-1)==="."+m[2])return true}return false}
function post(m){if(parent)window.parent.postMessage(m,parent)}
function poll(){if(stopped||document.hidden)return;var g=gen,h={"X-Communications-Embedded":"1"};if(token)h.Authorization="Bearer "+token;
fetch("/api/visitor/unread?inbox="+encodeURIComponent(d.slug),{headers:h,credentials:"include",cache:"no-store"}).then(function(r){if(g!==gen)return null;
if(r.status===401||r.status===204){stopped=true;if(timer)clearInterval(timer);if(r.status===401&&token)post({type:"session"});return null}return r.ok?r.json():null}).then(function(b){
if(b&&b.data&&g===gen)post({type:"unread",count:b.data.count})}).catch(function(){})}
window.addEventListener("message",function(ev){if(ev.source!==window.parent||!allowed(ev.origin))return;var m=ev.data||{};
if(m.type==="hello"){parent=ev.origin;if(typeof m.token==="string"&&/^[A-Za-z0-9_-]{20,128}$/.test(m.token))token=m.token;post({type:"ready",launcher:d.launcher});
if(!timer&&!stopped){poll();timer=setInterval(poll,30000)}}else if(m.type==="sleep"){stopped=true;gen++;if(timer)clearInterval(timer)}});
document.addEventListener("visibilitychange",function(){if(!document.hidden)poll()});
})();`;

export function statusDocument(input: StatusInput): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Chat status</title></head><body><script id="data" type="application/json">${jsonForHtml(input)}</script><script>${SCRIPT}</script></body></html>`;
}
