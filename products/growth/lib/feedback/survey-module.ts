import { SURVEY_CARD_CSS } from "./card-markup";

/**
 * Pinned by its sha384. It never fires in a page's first 5 seconds, and takes the visit's one asking turn
 * (`api.turn`): one thing asks a visit. An email link's handle (`gk`) is taken off the address at once and kept in
 * memory; revenue's `_gv` is read only after its `_gc` says yes or told.
 * Before the visitor allowed remembering it keeps nothing but the tab's notes (`sessionStorage`);
 * `allowRemembering(false)` deletes the rest. Every word is set as text; nothing from the configuration is parsed as
 * HTML. It names no product: it lives on customers' sites.
 */

/** Its address and sha384 are written into the loader's own text. */
export const SURVEY_SCRIPT = `(function(W,D){var S=W.SiteSignup;S&&S.module&&S.module("survey",function(A,L){if(!L||!L.length)return;
var C=A.C(),E=A.E,R="signup-"+A.key,dbg=/signup-debug/.test(location.hash),cur=0,wd=C.words.survey||{},U=new URLSearchParams(location.search),vn=0,
ss=function(){try{return W.sessionStorage}catch(e){}},ls=function(){try{return A.ok()&&W.localStorage}catch(e){}},
get=function(s,k){try{return s.getItem(k)}catch(e){}},put=function(s,k,v){try{s.setItem(k,v)}catch(e){}},
js=function(v,d){try{return JSON.parse(v)||d}catch(e){return d}},dr=js(get(ss(),R+"-d"),{}),K={},an,gk=U.get("gk"),kb;
if(gk)try{var u=new URL(location);u.searchParams.delete("gk");history.replaceState(history.state,"",u)}catch(e){}
kb=gk?{k:gk}:/(^|; )_gc=[13](;|$)/.test(D.cookie)&&(u=/(^|; )_gv=(\\w+)/.exec(D.cookie))?{v:u[2]}:0;
function at(e,o){for(var k in o)e.setAttribute(k,o[k]);return e}
function ap(p,c){p.appendChild(c);return c}
function inp(t,n,v){var i=E("input");i.type=t;i.name=n;if(v!=null)i.value=v;return i}
if(A.ok()){vn=js(get(ss(),R+"-v"),{n:0,t:Date.now()});vn.n++;put(ss(),R+"-v",JSON.stringify(vn))}
function pg(r){var p=location.pathname.toLowerCase(),m=0;if(p.length>1)p=p.replace(/\\/+$/,"");r.pages.rules.forEach(function(x){if(x.op==="is"?p===x.path:x.op==="starts"?!p.indexOf(x.path):p.indexOf(x.path)>=0)m=1});return r.pages.mode==="every"||(r.pages.mode==="only"?m:!m)}
function pr(r){return r.params.every(function(x){var v=U.get(x.name);return v!=null&&(x.op!=="is"||v===x.value)&&(x.op!=="contains"||v.indexOf(x.value)>=0)})}
function rf(r){var h="",c=r.cameFrom,m;try{h=new URL(D.referrer).hostname}catch(e){}if(h===location.hostname)h="";if(c.mode==="any")return 1;if(c.mode==="none")return!h;m=c.hosts.some(function(x){return h&&h.indexOf(x)>=0});return c.mode==="includes"?m:!m}
function dv(r){return r.devices==="all"||(r.devices==="wide")===A.wide()}
function vi(r){var v=r.visit;return!v.pages&&!v.seconds||vn&&(!v.pages||vn.n>=v.pages)&&(!v.seconds||Date.now()-vn.t>=v.seconds*1e3)}
function wh(s){var w=s.who;return w==="everyone"||(w==="unknown"?!K.known:(K.show||[]).indexOf(s.key)>=0)}
function ag(s){var l=ls(),v=l&&get(l,R+"-"+s.key);if(s.again==="answered"&&(K.skip||[]).indexOf(s.key)>=0)return 0;if(!v||s.again==="visit")return 1;return s.again==="answered"?v[0]!=="a":Date.now()-Date.parse(v.replace("a",""))>=s.days*864e5}
function sh(s){if(s.share>=100)return 1;if(!(s.key in dr)){dr[s.key]=Math.random()*100<s.share?1:0;put(ss(),R+"-d",JSON.stringify(dr))}return dr[s.key]}
function ok(s){var r=s.rules,c={pages:pg(r),params:pr(r),from:rf(r),devices:dv(r),visit:vi(r),who:wh(s),again:ag(s)},k;
for(k in c){if(dbg)console.info(s.debug+": "+k+": "+(c[k]?"yes":"no"));if(!c[k])return 0}k=sh(s);if(dbg)console.info(s.debug+": share: "+(k?"yes":"not drawn this visit"));return k}
function arm(s){var o=s.rules.opens,go=function(){var d=5e3-(Date.now()-A.t0);setTimeout(function(){if(pg(s.rules)&&dv(s.rules))op(s,0)},d>0?d:0)};
if(o.kind==="delay")setTimeout(go,o.seconds*1e3);
else if(o.kind==="scroll"){var f=function(){var m=D.documentElement.scrollHeight-W.innerHeight;if(m>0&&W.scrollY/m*100>=o.percent){W.removeEventListener("scroll",f);go()}};W.addEventListener("scroll",f,{passive:true})}
else if(o.kind==="exit")D.addEventListener("mouseout",function(e){if(!e.relatedTarget&&e.clientY<=0&&A.wide())go()});
else D.addEventListener("click",function(e){try{e.target.closest(o.selector)&&go()}catch(x){}})}
function bd(s,v){return v<=s.bands[0]?"low":v>=s.bands[1]?"high":"middle"}
function by(s,m,b){if(s.kind!=="choice")return m[bd(s,+b.get("s"))];var c=b.getAll("c"),l=s.choices.map(function(x){return x.id}).concat("other");for(var i=0;i<l.length;i++)if(c.indexOf(l[i])>=0&&m[l[i]])return m[l[i]]}
function op(s,p){if(cur||!A.turn(p))return;if(s.pf)return A.load("frame").then(function(F){F&&F(s,K)});cur=1;
var h=E("signup-survey"),rt=h.attachShadow({mode:"open"}),sv=at(E("div",A.wide()?"sv":"sv bar"),{role:"dialog","aria-modal":"false","aria-labelledby":"q"}),
x=at(E("button","x","\\u00d7"),{type:"button","aria-label":wd.close}),f=E("form","f"),n=at(E("p","n"),{role:"alert"}),sc=s.kind==="recommend"||s.kind==="rating",
auto=sc||s.kind==="choice"&&!s.multiple&&!s.other,tok,dn=0,tm,ptr,o,g,l,v;
ap(rt,E("style",null,${JSON.stringify(SURVEY_CARD_CSS)}));A.paint(sv);at(ap(rt,E("span","sr",wd.from)),{"aria-live":"polite"});ap(sv,x);ap(sv,E("h2","q",s.q)).id="q";ap(sv,f);n.hidden=1;
if(sc){v=s.max-s.min+1;g=ap(f,E("fieldset","f sc"+(v>6?" m":"")));g.style.setProperty("--n",v);ap(g,E("legend","sr",wd.score));
for(v=s.min;v<=s.max;v++){l=ap(g,E("label","tl"));ap(l,inp("radio","s",v));ap(l,E("span",null,v))}
if(s.lo||s.hi){l=ap(f,E("p","ends"));ap(l,E("span",null,s.lo));ap(l,E("span",null,s.hi))}}
else if(s.kind==="choice"){g=ap(f,E("fieldset","f"));ap(g,E("legend","sr",wd.answer));s.choices.concat(s.other?[{id:"other",label:s.other}]:[]).forEach(function(c){var q=ap(g,E("label","op"));ap(q,inp(s.multiple?"checkbox":"radio","c",c.id));ap(q,E("span",null,c.label))});
if(s.other){o=at(ap(f,inp("text","o")),{maxlength:200,"aria-label":wd.otherWords,"class":"in"});o.hidden=1}}
else at(ap(f,E("textarea","in")),{name:"w",maxlength:2e3,"aria-label":wd.answer});
if(K.known){ap(f,E("p","k",wd.known));l=ap(f,E("label","k"));an=ap(l,inp("checkbox","anon",1));ap(l,E("span",null,wd.leaveName))}
at(ap(at(ap(f,E("div","h")),{"aria-hidden":"true"}),inp("text",s.trap)),{tabindex:-1,autocomplete:"off"});
ap(f,n);at(ap(ap(f,E("div")),E("button","b",wd.send)),{type:"submit"});
function vals(){var b=new URLSearchParams();[].forEach.call(f.elements,function(e){if(e.name&&!e.hidden&&(!/radio|checkbox/.test(e.type)||e.checked))b.append(e.name,e.value)});return b}
function post(b,then){b.set("t",s.started);b.set("p",location.pathname.slice(0,300));b.set("d",W.innerWidth<720?"phone":W.innerWidth<1024?"tablet":"computer");if(tok)b.set("a",tok);if(kb&&!(an&&an.checked))b.set(kb.k?"k":"v",kb.k||kb.v);
fetch(A.base+"/api/public/surveys/"+s.key,{method:"POST",body:b}).then(function(r){return r.json()}).then(function(r){var q=r.state;if(q==="done"){tok=r.a||tok;return then()}
n.textContent=q==="too_many"?wd.tooMany:q==="closed"?wd.closed:wd.again;n.hidden=0;if(q==="closed"){f.hidden=1;ap(sv,n)}}).catch(function(){n.textContent=wd.again;n.hidden=0})}
function clr(){while(sv.childNodes.length>2)sv.removeChild(sv.lastChild)}
function th(b){clr();dn=1;ap(sv,E("p",null,by(s,s.th,b)||s.th._));if(s.review)at(ap(sv,E("a","b",s.review.label)),{href:s.review.url,target:"_blank",rel:"noopener"});tm=setTimeout(function(){rt.activeElement||cls()},8e3)}
function fu(b){var q=by(s,s.fu,b),k,a,r,c;if(!q)return th(b);clr();dn=1;k=ap(sv,E("form","f"));ap(k,E("label",null,q)).htmlFor="fw";a=at(ap(k,E("textarea","in")),{name:"w",maxlength:2e3,id:"fw"});
if(K.known&&s.qt&&!(an&&an.checked)&&(s.qt.f==null||+b.get("s")>=s.qt.f)){r=ap(k,E("label","k"));c=ap(r,inp("checkbox","q",1));ap(r,E("span",null,s.qt.w))}r=ap(k,E("div"));
at(ap(r,E("button","b",wd.send)),{type:"submit"});at(ap(r,E("button","sk",wd.skip)),{type:"button"}).onclick=function(){th(b)};
k.onsubmit=function(e){e.preventDefault();var w=new URLSearchParams();w.set("w",a.value);if(c&&c.checked)w.set("q",1);post(w,function(){th(b)})}}
function go(){var b=vals();if(b.get("s")||b.get("c")||(b.get("w")||"").trim())post(b,function(){fu(b)})}
f.onsubmit=function(e){e.preventDefault();go()};f.onpointerdown=function(){ptr=1};f.onkeydown=function(){ptr=0};
f.onchange=function(e){var q=e.target;if(o&&q.name==="c")o.hidden=!f.querySelector("[value=other]:checked");if(auto&&ptr&&(q.name==="s"||q.name==="c"))go()};
function cls(){if(!h.isConnected)return;clearTimeout(tm);if(!dn)A.seen("survey_closed",s.key);h.remove();cur=0;A.free();l=ls();l&&put(l,R+"-"+s.key,(dn?"a":"")+new Date().toISOString())}
x.onclick=cls;rt.addEventListener("keydown",function(e){if(e.key==="Escape")cls()});ap(rt,sv);ap(D.body,h);A.seen("survey_shown",s.key)}
S.survey=function(k){L.forEach(function(s){s.key===k&&op(s,1)})};
D.addEventListener("click",function(e){var b=e.target.closest&&e.target.closest("[data-signup-survey]");if(b){e.preventDefault();S.survey(b.getAttribute("data-signup-survey"))}});
function st(){for(var i=0;i<L.length;i++)if(L[i].rules.opens.kind!=="code"&&ok(L[i])){arm(L[i]);break}}
if(kb)fetch(A.base+"/api/public/sites/"+A.key+"/known",{method:"POST",body:JSON.stringify(kb)}).then(function(r){return r.json()}).then(function(r){K=r||{}}).finally(st);else st()})})(window,document);
`;

export const surveyModule = { name: "survey", text: SURVEY_SCRIPT, config: () => null } as const;
