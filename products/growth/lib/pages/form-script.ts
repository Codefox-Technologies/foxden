import { sha256Base64 } from "./sha256";

/**
 * A message counts only when it comes from one of the page's own frames (its `source`) at Pampas's address (its
 * `origin`, written beside the frame by the server). It takes an email link's handle (`gk`) off the address bar. It
 * writes no HTML, posts nothing and keeps nothing. A fixed text: the page's policy names it by its hash.
 */
export const FRAME_SCRIPT = `(function(){
var u=new URL(location.href);
if(u.searchParams.has("gk")){u.searchParams.delete("gk");try{history.replaceState(history.state,"",u)}catch(e){}}
var frames=document.querySelectorAll("iframe[data-growth-frame]");
addEventListener("message",function(e){
var d=e.data,f=null;
for(var i=0;i<frames.length;i++)if(frames[i].contentWindow===e.source)f=frames[i];
if(!f||!e.origin||e.origin!==f.getAttribute("data-origin")||!d||d.v!==1)return;
if(d.type==="pampas:height"&&typeof d.height==="number"&&d.height>=0&&d.height<=20000)f.style.height=Math.ceil(d.height)+"px";
});
})();`;

export const FRAME_SCRIPT_HASH = `sha256-${sha256Base64(FRAME_SCRIPT)}`;

/**
 * It sets the hidden link's `href` only when the value is a guide's own download page, `/d/<token>`: a `javascript:`
 * address, another site or a full address leaves the link hidden.
 */
export const GUIDE_LINK = `function link(a,v){if(typeof v!=="string"||!/^\\/d\\/[A-Za-z0-9._~-]{20,400}$/.test(v))return false;a.setAttribute("href",v);a.hidden=false;return true;}`;

/**
 * Every word was written into the page by the server; field errors go in with `textContent`. Without it the form is a
 * plain post, and the guide then comes by email only. Its own fixed text and hash, so a page without a guide carries
 * neither. A block drawn as a preview (`data-preview`) posts nothing.
 */
export const GUIDE_SCRIPT = `(function(){
${GUIDE_LINK}
var forms=document.querySelectorAll("form[data-growth-guide]");
for(var i=0;i<forms.length;i++)wire(forms[i]);
function wire(form){
var box=form.closest("[data-guide-block]");
function all(s){return box.querySelectorAll(s);}
function note(name){var n=all("[data-note]");for(var j=0;j<n.length;j++)n[j].hidden=n[j].getAttribute("data-note")!==name;}
function show(name){var p=box.querySelector('[data-answer="'+name+'"]')||box.querySelector('[data-answer="closed"]');form.hidden=true;note("");if(p){p.hidden=false;p.focus();}}
form.addEventListener("submit",function(event){
event.preventDefault();
if(form.hasAttribute("data-preview")){note("preview");return;}
var button=form.querySelector("[type=submit]");
if(button.disabled)return;
var errs=all("[data-error-for]");
for(var k=0;k<errs.length;k++){errs[k].hidden=true;errs[k].textContent="";var was=document.getElementById(errs[k].getAttribute("data-field"));if(was)was.removeAttribute("aria-invalid");}
note("");
button.disabled=true;
button.setAttribute("aria-busy","true");
fetch(form.action,{method:"POST",body:new FormData(form),headers:{accept:"application/json"},credentials:"omit"})
.then(function(res){return res.json().catch(function(){return {};});})
.then(function(body){
button.disabled=false;
button.removeAttribute("aria-busy");
var state=body&&body.state;
if(state==="done"){var a=box.querySelector("[data-download]");if(a)link(a,body.download);show("done");}
else if(state==="invalid"){
var errors=body.errors||{},first=null;
for(var e=0;e<errs.length;e++){var key=errs[e].getAttribute("data-error-for");if(Object.prototype.hasOwnProperty.call(errors,key)){errs[e].textContent=String(errors[key]);errs[e].hidden=false;var bad=document.getElementById(errs[e].getAttribute("data-field"));if(bad)bad.setAttribute("aria-invalid","true");if(!first)first=bad;}}
if(first)first.focus();
}else if(state==="captcha"||state==="too_many"){note(state);}
else{show(state==="archived"?"archived":"closed");}
})
.catch(function(){button.disabled=false;button.removeAttribute("aria-busy");show("closed");});
});
}
})();`;

export const GUIDE_SCRIPT_HASH = `sha256-${sha256Base64(GUIDE_SCRIPT)}`;
