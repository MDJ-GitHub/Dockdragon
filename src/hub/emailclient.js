import {rpc, navigate} from './bridge.js';

let A={};
const F=[['all','All'],['unread','Unread'],['read','Read'],['spam','Spam'],['sent','Sent'],['trash','Trash']];
let M=[];
let S={f:'all',a:'all',sa:[],sort:1,sel:null,q:'',rep:null,th:'dark',tint:null,bg:1,bgc:'nature',img:1,imgall:0,notif:1,rnotif:1,badge:1,ap:{},rf:'all',feed:null,feedA:null};
let FEEDS=[];
function rssAcc(){return Object.keys(A).find(k=>A[k].p==='rss')||null}
function rssAccs(){return Object.keys(A).filter(k=>A[k].p==='rss')}
const $=s=>document.querySelector(s);
const isPw=p=>p==='imap'||p==='pop3';   // accounts with a user name and password
const ago=m=>m<60?m+' min':m<1440?Math.round(m/60)+' h':Math.round(m/1440)+' d';
// All mail text is escaped before goes into innerHTML.
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// ---- account profiles (name, emoji/picture, colour, order) ----
// Kept in this page's localStorage, keyed by the engine's account id. Nothing in mailcore changes.
const ls=(k,d)=>{try{const v=JSON.parse(localStorage.getItem(k));return v==null?d:v}catch(e){return d}};
const lw=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
const PO=['gmail','outlook'];                         // default order
const svg=s=>'data:image/svg+xml,'+encodeURIComponent(s);
const PI={
gmail:svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="52 42 88 66"><path fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6"/><path fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15"/><path fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2"/><path fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92"/><path fill="#c5221f" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2"/></svg>'),
outlook:svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="9" y="6" width="21" height="20" rx="2.5" fill="#0078d4"/><path d="M9 8.5C9 7.1 10.1 6 11.5 6h16C28.9 6 30 7.1 30 8.5v1L19.5 17 9 9.5z" fill="#28a8ea"/><path d="M9 10l10.5 7.5L30 10v2L19.5 19.5 9 12z" fill="#50d9ff" opacity=".85"/><rect x="2" y="9" width="15" height="15" rx="2.5" fill="#0364b8"/><ellipse cx="9.5" cy="16.5" rx="3.3" ry="4" fill="none" stroke="#fff" stroke-width="2"/></svg>'),
yahoo:svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#6001d2"/><path d="M7.5 9.5l5 8.5v6M17.5 9.5L12.5 18" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M23.5 8.5l-1.2 9" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="22" cy="22.4" r="1.9" fill="#fff"/></svg>')
};
// IMAP/SMTP and POP3/SMTP: a drawn envelope (POP3 adds a download badge). Shapes, not squares and not an emoji.
const ENVG='<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9ec1ff"/><stop offset="1" stop-color="#4a82e6"/></linearGradient></defs><rect x="1.5" y="6" width="29" height="20" rx="3.6" fill="url(#g)"/><path d="M3.2 9.2L16 18.4l12.8-9.2" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>';
const IMAPI=svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'+ENVG+'</svg>');
const POP3I=svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'+ENVG+'<circle cx="25" cy="23.5" r="7.4" fill="#2ea043" stroke="#fff" stroke-width="1.6"/><path d="M25 19.6v6.4M22.2 23.6L25 26.4l2.8-2.8" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>');
const IMAPIMG='<img class="pi big" src="'+IMAPI+'" alt="">';
const POP3IMG='<img class="pi big" src="'+POP3I+'" alt="">';
const EMC={
'Faces':'😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😎 🤩 🥳 😏 🤔 🤓 🧐 😴 🤯 😱 🥶 🤠 🤡 👻 💀 👽 🤖 😺 😈 🥸 🫠 😌 😜 🤗 🙃',
'People':'👋 👍 👏 🙌 💪 🧠 👀 🫶 ✌️ 🤞 🖖 🤟 🤘 👌 🫡 🙏 🧑‍💻 🧑‍🚀 🧑‍🎨 🧑‍🔧 🦸 🧙 🧛 🥷',
'Animals':'🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦉 🦄 🐝 🦋 🐢 🐙 🦑 🐬 🐳 🦈 🐊 🦖 🐺 🦝 🦅 🐍 🦎 🐞 🕷️ 🦂 🐘 🦒 🦓 🐪 🦘 🐿️ 🦔 🦦 🐾',
'Nature':'🌿 🌱 🌲 🌴 🌵 🍀 🍁 🌸 🌻 🌹 🌈 ☀️ 🌙 ⭐ 🌟 ⚡ 🔥 💧 🌊 ❄️ ☁️ 🌍 🪐 🌋 ⛄ 🌪️ ☔ 🍄 🪴 🌾',
'Food':'🍎 🍊 🍋 🍌 🍉 🍇 🍓 🍑 🥑 🍕 🍔 🌮 🍟 🍩 🍪 🎂 🍫 🍿 ☕ 🍵 🍺 🥤 🍜 🍣 🥐 🧀 🍦 🍒 🥕 🌶️',
'Activities':'⚽ 🏀 🏈 🎾 🏐 🎱 🏓 🥊 🎮 🕹️ 🎲 🎯 🎸 🎹 🥁 🎧 🎤 🎬 🎨 🧩 ♟️ 🏆 🥇 🎻 🎺 🏹 🛹 🏄 🚴 🏋️',
'Travel':'🚗 🚕 🚀 ✈️ 🚁 ⛵ 🚲 🏍️ 🚂 🏠 🏢 🏰 🗼 🗽 🏝️ ⛰️ 🗺️ ⛺ 🚢 🛸 🏛️ 🌆 🌉 🎡',
'Objects':'💼 📚 📝 ✏️ 📎 📌 🔑 🔒 💡 🔧 ⚙️ 🛠️ 💻 🖥️ ⌨️ 🖱️ 📱 📷 🔭 🔬 💊 🎁 💎 💰 🧲 📦 📬 📮 ✉️ 📅 ⏰ 🧳 🛒 🪙 🔋 📡 🧪 🧰 ✂️ 🗂️ 📊 📈 🧾',
'Symbols':'❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💯 ✅ ❌ ❓ ❗ ♻️ ⚠️ 🔔 🏁 🚩 🔰 💬 💭 ➕ ♾️ 🔆 ✨ 💫 🎉 🎊 🔴 🟠 🟡 🟢 🔵 🟣'
};
const hsl=(h,s,l)=>{s/=100;l/=100;const a=s*Math.min(l,1-l),f=n=>{const k=(n+h/30)%12;return Math.round(255*(l-a*Math.max(-1,Math.min(k-3,9-k,1)))).toString(16).padStart(2,'0')};return'#'+f(0)+f(8)+f(4)};
// 12 columns: brand + greys (the 12th cell is the custom picker), then 5 tones of 12 hues
const SW=['#ea4335','#0078d4','#6001d2','#34a853','#fbbc04','#111111','#3c4043','#5f6368','#9aa0a6','#dadce0','#ffffff']
  .concat([[75,26],[80,38],[85,50],[85,62],[85,76]].flatMap(([s,l])=>[0,30,60,90,120,150,180,210,240,270,300,330].map(h=>hsl(h,s,l))));
let PC=null;var dragK=null;
// RSS has no accounts: a plain list of feeds. These are its page-side settings.
let RSSCOL=ls('ec.rsscol',null);            // colour of the RSS strip (null = the default orange)
let FH=!!ls('ec.feedsHide',0);             // feed list hidden
let FEV=Math.max(0,Math.min(1440,Math.round(+ls('ec.feedev',0))||0));   // refresh minutes for the next feed (0 = the default)
let FLIMN=Math.max(0,Math.min(100,Math.round(+ls('ec.feedlim',0))||0)); // new items per fetch for the next feed (0 = not limited)
let FEVL=FEV||30,FLIML=FLIMN||10;           // the last custom numbers, offered again when a box is ticked
let RSSCFG={mins:15};                      // Settings: the default minutes between fetches (the engine keeps it)             // Settings: minutes between slow/limited fetches, new items per limited fetch (the engine keeps them)
const profs=()=>PC??=ls('ec.profiles',{});
const prof=k=>{const v=A[k]||{},sv=profs()[k],p=sv||{};return{name:p.name||v.n||'?',color:(v.p==='rss'&&RSSCOL)||p.color||v.c||'#5f6368',emoji:p.emoji||'',img:p.img||'',prov:v.p,mode:p.mode||(!sv?'logo':p.img?'img':p.emoji?'emoji':'letter')}};
const col=k=>prof(k).color;
const inAll=k=>profs()[k]?.inall!==false;
// Per-account notification / badge switches. The engine is the one that applies them (it decides what the
// browser shows), so they live there; S.ap is this page's copy, read back in loadNotif().
const apNotify=k=>S.ap[k]?.notify!==false,apBadge=k=>S.ap[k]?.badge!==false;
function saveAcctPrefs(k,notify,badge){
  if(apNotify(k)===notify&&apBadge(k)===badge)return;
  S.ap[k]={notify,badge};
  rpc('set_settings',{account_prefs:{[k]:{notify,badge}}}).catch(()=>toast('Could not save the notification settings.'));
}
// Account filter: S.sa holds the accounts that are switched on (empty = every account).
// S.a stays the single account when exactly one is on, otherwise 'all' (other code relies on that).
const selA=k=>!S.sa.length||S.sa.includes(k);
const setSel=a=>{S.sa=a;S.a=a.length===1?a[0]:'all'};
const has=p=>(p.mode==='img'&&!!p.img)||(p.mode==='emoji'&&!!p.emoji)||(p.mode==='logo'&&!!PI[p.prov]);
const ink=c=>{const m=/^#?([0-9a-f]{6})$/i.exec(c);if(!m)return'#fff';const n=parseInt(m[1],16);return(0.299*(n>>16)+0.587*(n>>8&255)+0.114*(n&255))>165?'#111':'#fff'};
const cls=p=>has(p)?' has'+(p.mode==='logo'?' logo':''):'';
const face=p=>p.mode==='img'&&p.img?`<img src="${esc(p.img)}" alt="">`:p.mode==='emoji'&&p.emoji?esc(p.emoji):p.mode==='logo'&&PI[p.prov]?`<img class="pl" src="${PI[p.prov]}" alt="">`:esc(([...String(p.name).trim()][0]||'?').toUpperCase());
function keys(){const o=ls('ec.order',[]);return Object.keys(A).filter(k=>A[k].p!=='rss').sort((a,b)=>{const x=o.indexOf(a),y=o.indexOf(b);if(x>=0&&y>=0)return x-y;if(x>=0)return -1;if(y>=0)return 1;return PO.indexOf(A[a].p)-PO.indexOf(A[b].p)})}
function cfFill(){$('#cf').innerHTML=keys().filter(k=>A[k].p!=='rss').map(k=>`<option value="${k}">${esc(A[k].e)}</option>`).join('')}
// ---- drafts: unfinished mail closed with the X, kept in this page's storage (no attachments) ----
let curDraft=null,base='';
const drafts=()=>ls('ec.drafts',[]);
const saveDrafts=a=>lw('ec.drafts',a);
const snap=()=>[$('#cf').value,$('#ct').value,$('#cc').value,$('#cs').value,$('#cb').value].join('\u0001');
const uu=m=>m.u||(m.id===S.pin&&m.id===S.sel);
// All = every folder, plus the RSS items. Read = read mail that is not Spam, Sent or Trash.
const vis=(f,rm=S.f==='rss')=>rm?M.filter(m=>m.f==='rss'&&selA(m.a)&&(!S.feed||(m.fa===S.feed&&(!S.feedA||m.a===S.feedA)))&&(f==='unread'?uu(m):f==='read'?!uu(m):true)):M.filter(m=>selA(m.a)&&(f==='all'?(S.sa.length>0||inAll(m.a)):(m.f!=='rss'&&(f==='unread'?uu(m)&&m.f==='inbox':f==='read'?!uu(m)&&m.f!=='spam'&&m.f!=='sent'&&m.f!=='trash':m.f===f))));
let lastSk='';
// ---- RSS pictures in the list: the engine finds the first real picture of an item and returns it as a data: URL ----
const TH=new Map(),THQ=[],THS=new Set();let thBusy=0;
function thumbs(L){
  let n=0;
  for(const m of L){
    if(m.f!=='rss'||!m.real)continue;
    const k=m.a+'/'+m.uid;if(TH.has(k)||THS.has(k))continue;
    if(++n>40)break;THS.add(k);THQ.push({k,a:m.a,uid:m.uid});
  }
  thPump();
}
function thPump(){
  while(thBusy<3&&THQ.length){
    const j=THQ.shift();thBusy++;
    (async()=>{
      let u='';
      try{const r=await rpc('rss_thumb',{account_id:j.a,uid:j.uid});if(r&&r.ok&&r.result&&typeof r.result.data_url==='string')u=r.result.data_url}catch(e){}
      TH.set(j.k,u);thBusy--;
      if(u)document.querySelectorAll('#list .m[data-tk]').forEach(el=>{
        if(el.dataset.tk!==j.k||el.querySelector('.th'))return;
        const im=document.createElement('img');im.className='th';im.alt='';im.src=u;el.appendChild(im);el.classList.add('hasimg');
      });
      thPump();
    })();
  }
}
function list(){const fv=S.f==='rss';$('#main').classList.toggle('rss',fv);$('#main').classList.toggle('nofeeds',fv&&FH);if(fv)feedsView();const FK=S.f==='rss'?'all':S.f,sk=S.f+'|'+S.sa.join(',')+'|'+(S.f==='rss'?S.feed+'@'+S.feedA:''),keepSc={};if(lastSk===sk)document.querySelectorAll('#list .sec[data-k] .sc').forEach(el=>{keepSc[el.parentNode.dataset.k]=el.scrollTop});const keepPane=lastSk===sk?$('#list').scrollTop:0;lastSk=sk;
let L=vis(FK).filter(m=>(m.from+m.subj+m.body).toLowerCase().includes(S.q.toLowerCase())).sort((a,b)=>(S.sort&&uu(a)!==uu(b)?uu(b)-uu(a):a.age-b.age));
const rw=m=>{const tk=m.f==='rss'?m.a+'/'+m.uid:'',tu=tk?TH.get(tk):'';return `<div class="m ${m.u?'u':''} ${S.sel===m.id?'sel':''}${tu?' hasimg':''}" data-id="${m.id}"${tk?` data-tk="${esc(tk)}"`:''} style="--pc:${col(m.a)}"><span class="t">${ago(m.age)}</span><span class="f">${esc(m.from)}</span><span class="s">${esc(m.subj)}</span>${tu?`<img class="th" src="${tu}" alt="">`:''}</div>`};const E=t=>`<div class="empty">${t}</div>`,ls=$('#list');
const q=S.q.toLowerCase(),DR=(S.f==='sent'||S.f==='all')?drafts().filter(d=>selA(d.a)&&(d.to+d.subj+(d.bh?htmlToText(d.body):d.body)).toLowerCase().includes(q)).sort((x,y)=>y.t-x.t):[];
const dw=d=>`<div class="m dr" data-draft="${d.id}" style="--pc:${col(d.a)}"><span class="t">${ago(Math.max(0,Math.round((Date.now()-d.t)/6e4)))}</span><span class="f">${esc(d.to||'(no recipient)')}</span><span class="s">${esc(d.subj||'(no subject)')}</span></div>`;
const DC=(S.f==='sent'||DR.length)?`<div class="sec dr" data-k="dr"><div class="sh">Drafts \u00B7 ${DR.length}</div><div class="sc">${DR.map(dw).join('')||'<div class="empty sm">No drafts</div>'}</div></div>`:'';
const W=S.f==='rss'||S.f==='all'?'item':'email',cnt=n=>`${W==='item'?'Items':'Emails'} \u00B7 ${n}`;
ls.classList.add('two');
if(S.sort&&!['unread','sent','read'].includes(FK)){const U=L.filter(uu),D=L.filter(m=>!uu(m));ls.innerHTML=DC+`<div class="sec un" data-k="un"><div class="sh">Unread \u00B7 ${U.length}</div><div class="sc">${U.map(rw).join('')||E(W==='item'?'No unread items':'No unread mail')}</div></div><div class="sec" data-k="rd"><div class="sh">Read \u00B7 ${D.length}</div><div class="sc">${D.map(rw).join('')||E(W==='item'?'No read items':'No read mail')}</div></div>`}
else ls.innerHTML=DC+`<div class="sec" data-k="rd"><div class="sh">${cnt(L.length)}</div><div class="sc">${L.map(rw).join('')||E(W==='item'?'No items here':'No messages here')}</div></div>`;
// "Load more": at the very bottom of the mail list, when mail accounts are selected that may have older mail
{const ids=keys().filter(k=>A[k].p!=='rss'&&selA(k)&&!NOMORE[k]);
 if(realMode&&S.f!=='rss'&&!S.q&&ids.length){
  const scs=ls.querySelectorAll('.sec:not(.dr) .sc'),last=scs[scs.length-1];
  if(last)last.insertAdjacentHTML('beforeend',`<button class="lm${LMBUSY?' busy':''}" data-lm="1"${LMBUSY?' disabled':''}>${LMBUSY?'Loading\u2026':'Load 50 more emails'}<small>${ids.length===1?'from '+esc(calName(ids[0])):'from each of '+ids.length+' accounts'}</small></button>`)}}
ls.scrollTop=keepPane;ls.querySelectorAll('.sec[data-k] .sc').forEach(el=>{const v=keepSc[el.parentNode.dataset.k];if(v)el.scrollTop=v});thumbs(L)}
let ER={},NOMORE={},LMBUSY=false,realMode=false,NOACC=false; // declared here: list() and bars() run during start-up, before the code further down
function bars(){const ra=M.filter(m=>m.f==='rss'&&m.u).length;
// The Unread counter always counts mail (the selected mail accounts, or every mail account when only RSS accounts are selected).
const ms=S.sa.filter(x=>A[x]&&A[x].p!=='rss'),mailUn=M.filter(m=>m.u&&m.f==='inbox'&&uu(m)&&(!ms.length||ms.includes(m.a))).length;
$('#fl').innerHTML=F.map(([k,n])=>{const c=k==='unread'?mailUn:0;return `<button data-f="${k}" class="${S.f===k?'on':''}">${n}${k==='unread'&&c?`<span class="n">${c}</span>`:''}</button>`}).join('')+`<button data-f="rss" class="rt${S.f==='rss'?' on':''}">RSS${ra?`<span class="n">${ra}</span>`:''}</button>`;
const un=a=>M.filter(m=>(a==='all'||m.a===a)&&m.u&&(m.f==='inbox'||m.f==='rss')).length;
const ac=k=>{const p=prof(k),n=un(k);return `<button class="acc${cls(p)}${ER[k]?' err':''}${S.sa.includes(k)?' on':''}" data-a="${k}" draggable="true" style="--pc:${esc(p.color)};--pt:${ink(p.color)}" title="${esc(p.name)}${A[k].p==='rss'?'':' \u00B7 '+esc(A[k].e)}${ER[k]?' \u2014 NOT CONNECTED: '+esc(ER[k]):''} (drag to move, right-click to edit)">${face(p)}${n?`<b>${n}</b>`:''}${ER[k]?'<i class="eb">!</i>':''}</button>`};
if(dragK)return;
{const el=$('#ac'),sl=(el.querySelector('.acs')||{}).scrollLeft||0;
el.classList.toggle('one',S.sa.length>0);el.classList.toggle('many',keys().length>7);
el.innerHTML='<button class="asc" data-s="-1" title="Scroll left" tabindex="-1">\u2039</button><div class="acs">'+keys().map(ac).join('')+'</div><button class="asc" data-s="1" title="Scroll right" tabindex="-1">\u203A</button><button class="acc add" title="Add account">+</button>'+`<button class="acc all${!S.sa.length?' on':''}" data-a="all" title="All accounts">All${un('all')?`<b>${un('all')}</b>`:''}</button>`;
const sc=el.querySelector('.acs');sc.scrollLeft=sl;ascState()}}
// The whole reading card slides (and fades) a short way: calendar -> mail moves the old card out to the right (the mail card
// comes in from the left), mail -> calendar slides it back; mail -> mail moves down when the new mail is above the old one
// in the list, else up. The outgoing card is a copy of the card (same frame, same look) laid over it in #main.
let shownKey=null,ORD=[];
function slideGhost(rd){
  const g=rd.cloneNode(true);
  g.classList.add('ghost');
  g.style.cssText=`position:absolute;left:${rd.offsetLeft}px;top:${rd.offsetTop}px;width:${rd.offsetWidth}px;height:${rd.offsetHeight}px;margin:0;overflow:hidden;pointer-events:none;z-index:2`;
  // The copy of a mail frame has to load again, and until it has, it would show white: even a dark mail flashed white while
  // it slid away. So the copy's frame starts in the colour the mail has in the middle of the live frame.
  const live=[...rd.querySelectorAll('iframe')];
  g.querySelectorAll('iframe').forEach((f,i)=>{
    f.setAttribute('scrolling','no');
    let c='#fff';
    try{
      const d=live[i].contentDocument,w=live[i].contentWindow;
      const bg=e=>{const v=e?w.getComputedStyle(e).backgroundColor:'';return v&&v!=='transparent'&&!/rgba\(.*,\s*0\)$/.test(v)?v:null};
      let e=d.elementFromPoint(Math.max(1,live[i].clientWidth/2),Math.min(live[i].clientHeight/2,160));
      c=null;while(e&&!(c=bg(e)))e=e.parentElement;
      c=c||bg(d.body)||'#fff';
    }catch(err){c='#fff'}
    f.style.backgroundColor=c;
  });
  g._sc=rd.scrollTop;return g;
}
// The glass of a card is a pre-blurred copy of the wallpaper with "background-attachment: fixed". While the card is
// moved by a transform animation Chromium paints that fixed picture inside the moving card (it travels with it) and
// only snaps it back to the screen a moment after the slide ends - that was the "weird, then corrects itself" look.
// For the length of the slide the picture is therefore placed by hand (cover + centre of the window, minus the card's
// own offset) and its position is animated together with the card, so it stays exactly where the real wallpaper is.
function glassComp(el){
  const bd=document.body;
  if(!bd.classList.contains('bgon')||bd.classList.contains('fr')||!WPA)return null;
  const cs=getComputedStyle(el);if(!/url\(/.test(cs.backgroundImage))return null;
  const r=el.getBoundingClientRect(),W=innerWidth,H=innerHeight,sh=Math.max(W/WPA,H),sw=sh*WPA,
    x=(W-sw)/2-r.left-(parseFloat(cs.borderLeftWidth)||0),y=(H-sh)/2-r.top-(parseFloat(cs.borderTopWidth)||0);
  el.style.backgroundAttachment='scroll, scroll';el.style.backgroundSize=`auto, ${sw}px ${sh}px`;
  const pos=(tx,ty)=>`0px 0px, ${(x-tx).toFixed(2)}px ${(y-ty).toFixed(2)}px`;
  el.style.backgroundPosition=pos(0,0);
  return pos;
}
function clearGlass(el){['backgroundAttachment','backgroundSize','backgroundPosition'].forEach(k=>{el.style[k]=''})}
function slideRun(rd,g,prev,key,tok,old){
  const mn=rd.parentNode;
  if(!rd.animate||matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  const T=prev==='cal'||key==='cal'?56:40;let from,out;
  if(prev==='cal'){from=[-T,0];out=[T,0]}
  else if(key==='cal'){from=[T,0];out=[-T,0]}
  else{const a=old.indexOf(prev),b=old.indexOf(key),down=a>=0&&b>=0&&b<a;from=[0,down?-T:T];out=[0,down?T:-T]}
  const cr=glassComp(rd),cg=glassComp(g),bp=(f,t)=>f?{backgroundPosition:f(t[0],t[1])}:{};
  mn.classList.add('slx');
  const end=()=>{g.remove();if(rd._tok===tok){clearGlass(rd);rd.classList.remove('sliding');rd._sl=null;mn.classList.remove('slx');}};
  const o={duration:340,easing:'cubic-bezier(.22,1,.36,1)'};
  rd.classList.add('sliding');rd._sl=1;
  rd.animate([{transform:`translate(${from[0]}px,${from[1]}px)`,opacity:0,...bp(cr,from)},{transform:'none',opacity:1,...bp(cr,[0,0])}],o);
  mn.appendChild(g);g.scrollTop=g._sc;
  g.animate([{transform:'none',opacity:1,...bp(cg,[0,0])},{transform:`translate(${out[0]}px,${out[1]}px)`,opacity:0,...bp(cg,out)}],{...o,fill:'forwards'}).onfinish=end;
  setTimeout(end,600);
}
function read(){
  const m=M.find(x=>x.id===S.sel),rd=$('#read'),key=m?m.id:'cal',prev=shownKey;
  // A mail opened for the first time has no body yet. Drawing the card empty and then again when the body arrives made its
  // glass jump for a frame, so the first drawing waits (at most 300 ms) for the body and the card slides in once, finished.
  if(m&&m.real&&!m.loaded&&m.fetching&&!m._late){
    if(!m._wt)m._wt=setTimeout(()=>{m._late=true;m._wt=0;if(S.sel===m.id)read()},300);
    return;
  }
  if(prev===key&&rd._sl){
    // The same item is drawn again while its slide is running (its body or images just arrived): the card keeps sliding.
    readRender(m);rd.classList.toggle('cal',!m);
    return;
  }
  const tok=rd._tok=(rd._tok||0)+1;rd.classList.remove('sliding');rd._sl=null;
  rd.getAnimations().forEach(x=>x.cancel());clearGlass(rd);rd.parentNode.classList.remove('slx');
  rd.parentNode.querySelectorAll(':scope>.ghost').forEach(x=>x.remove());
  const ghost=prev!==null&&prev!==key?slideGhost(rd):null;
  if(ghost)rd.scrollTop=0;
  readRender(m);
  rd.classList.toggle('cal',!m);shownKey=key;
  const old=ORD;ORD=[...document.querySelectorAll('#list .m[data-id]')].map(x=>+x.dataset.id);
  if(ghost)slideRun(rd,ghost,prev,key,tok,old);
}
function readRender(m){
if(!m){calView();return}
const rs=m.f==='rss',act='<div class="mact">'+(rs?'':'<button data-a="reply">\u21A9 Reply</button><button data-a="all">\u21A9\u21A9 Reply all</button><button data-a="fwd">\u21AA Forward</button>')+'<button data-a="unread">\u2709 Mark unread</button>'+(rs?'':'<button data-a="spam">\u26A0 '+(m.f==='spam'?'Not spam':'Spam')+'</button>')+'<button data-a="del">\u{1F5D1} Delete</button>'+(m.imgBusy?IMGLD:'')+(m.imgFailed&&!m.imgBusy?'<button class="imgre" data-a="loadimg">'+(m.imgFound?m.imgLoaded+'/'+m.imgFound+' ':'')+'reload images</button>':'')+'</div>';
const rl=m.f==='rss'&&m.link?'<div class="rlink"><button class="snd" data-a="openlink">Open original \u2197</button></div>':'';
$('#read').innerHTML=`<div class="rd${m.real&&m.html?' html':''}">${act}<h2>${esc(m.subj)}</h2><div class="meta"><span class="tag" style="background:${col(m.a)}">${esc(prof(m.a).name)}</span><span class="sw">${senderHtml(m)}</span><span class="ag">· ${ago(m.age)} ago</span></div>${rl}${attsRow(m)}${m.real?(m.html?`<iframe id="mailframe" title="Message" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe>`:`<div style="white-space:pre-wrap;word-break:break-word;margin-top:8px">${m.loaded?mailText(m.body):''}</div>`):`<p>${mailText(m.body)}</p><p>Best regards,<br>${esc(m.from)}</p>`}${S.rep?`<div class="rb"><b>${esc(S.rep)}</b><textarea placeholder="Write your reply…"></textarea><button class="snd" data-a="send">Send</button></div>`:''}</div>`;
const mf=$('#mailframe');if(mf){const sm=(m.sm&&m.smSrc===m.html)?m.sm:(m.sm=starMail(m.html),m.smSrc=m.html,m.sm);frameHook(mf,sm.a);const rdy=()=>mf.classList.add('rdy');mf.addEventListener('load',rdy,{once:true});setTimeout(rdy,700);mf.srcdoc=frameDoc(sm.h)}}
// The mail's own HTML (already cleaned by the engine) is shown in a frame that has no script, no
// network and no access to this page: sandbox + its own Content-Security-Policy.
function frameDoc(html){return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; font-src data:"><base target="_blank"><style>html{background:#fff;color:#202124}body{margin:12px;font:14px/1.5 Segoe UI,Roboto,Arial,sans-serif;word-break:break-word}img{max-width:100%;height:auto}a{color:#1a0dab}.ecs{color:#f5b400;cursor:pointer;margin:0 2px;user-select:none}.ecs:hover{color:#c98a00}a[data-ecm]{cursor:pointer;text-decoration:underline}</style>'+html}
// ---- stars: save the sender, and write to any address found inside a message ----
const emRe=()=>/[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+/g;
const EMOK=/^[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+$/,EMMAX=60;
// Star next to the sender's address in the header: saves it to / removes it from the address book (same list as the book's stars).
function senderHtml(m){
  const a=m.real&&m.f!=='rss'&&m.f!=='sent'&&m.fa&&EMOK.test(String(m.fa))?String(m.fa).toLowerCase():'';
  if(!a)return esc(m.from);
  const on=savedAB().some(x=>x.a===a);
  return esc(m.from)+(m.from&&m.from!==m.fa?` <span class="sa">&lt;${esc(m.fa)}&gt;</span>`:'')+`<button type="button" class="ssv${on?' on':''}" data-a="savesender" data-ad="${esc(a)}" title="${on?'Remove from saved addresses':'Save this address'}">${on?'\u2605':'\u2606'}</button>`;
}
function toggleSaved(b){
  const a=b.dataset.ad,m=M.find(x=>x.id===S.sel),n=m&&m.from&&m.from!==m.fa?m.from:'',s=savedAB(),i=s.findIndex(x=>x.a===a),on=i<0;
  if(on){s.unshift({a,n});toast('Saved '+a+' to the address book.')}else s.splice(i,1);
  lw('ec.saved',s);b.classList.toggle('on',on);b.textContent=on?'\u2605':'\u2606';b.title=on?'Remove from saved addresses':'Save this address';
  if($('#ab').classList.contains('show'))abRender();
}
// Plain-text messages: every address gets a star right behind it.
function mailText(t){
  t=String(t);const re=emRe();let out='',last=0,n=0,x;
  while(n<EMMAX&&(x=re.exec(t))){n++;out+=esc(t.slice(last,x.index))+esc(x[0])+`<button type="button" class="ecs" data-to="${esc(x[0])}" title="Write to ${esc(x[0])}">\u2605</button>`;last=x.index+x[0].length}
  return out+esc(t.slice(last));
}
// HTML messages: the engine's cleaned HTML is parsed (nothing runs), stars are added behind every address and
// mailto link, and links that are not http(s) are dropped. a = the addresses, h = the new HTML.
function starMail(html){
  const addrs=[];
  try{
    const d=new DOMParser().parseFromString(html,'text/html');
    const idx=a=>{a=a.toLowerCase();let i=addrs.indexOf(a);if(i<0)i=addrs.push(a)-1;return i};
    const star=i=>{const s=d.createElement('span');s.className='ecs';s.setAttribute('role','button');s.tabIndex=0;s.dataset.i=String(i);s.title='Write to '+addrs[i];s.textContent='\u2605';return s};
    d.querySelectorAll('a[href]').forEach(a=>{
      const h=a.getAttribute('href')||'';
      if(/^mailto:/i.test(h)){
        let to='';try{to=decodeURIComponent(h.slice(7).split('?')[0].split(',')[0]).trim()}catch(e){}
        if(EMOK.test(to)&&(addrs.length<EMMAX||addrs.includes(to.toLowerCase()))){const i=idx(to);a.dataset.ecm=String(i);a.removeAttribute('href');a.after(star(i))}else a.removeAttribute('href');
      }else if(!/^https?:/i.test(h.trim()))a.removeAttribute('href');
    });
    const w=d.createTreeWalker(d.body,NodeFilter.SHOW_TEXT),hits=[];
    for(let n=w.nextNode();n;n=w.nextNode()){
      if(n.parentElement&&n.parentElement.closest('a,script,style,textarea,title,.ecs'))continue;
      if(emRe().test(n.nodeValue))hits.push(n);
    }
    for(const n of hits){
      const t=n.nodeValue,re=emRe(),f=d.createDocumentFragment();let last=0,x,any=false;
      while((x=re.exec(t))){
        const al=x[0].toLowerCase();
        if(addrs.length>=EMMAX&&!addrs.includes(al))break;
        f.append(t.slice(last,x.index),x[0],star(idx(al)));last=x.index+x[0].length;any=true;
      }
      if(any){f.append(t.slice(last));n.replaceWith(f)}
    }
    return{a:addrs,h:d.head.innerHTML+d.body.innerHTML};
  }catch(e){return{a:[],h:html}}
}
// The frame runs no script, but it shares this page's origin, so clicks inside it are handled from here.
function frameHook(mf,addrs){
  mf.addEventListener('load',()=>{
    let doc;try{doc=mf.contentDocument}catch(e){return}if(!doc)return;
    const mm=M.find(x=>x.id===S.sel);if(mm&&(mm.imgBusy||mm.remote))markImgs(doc);
    const go=e=>{
      const t=e.target&&e.target.closest&&e.target.closest('.ecs[data-i],a[data-ecm]');if(!t)return;
      const a=addrs[+(t.dataset.i!==undefined?t.dataset.i:t.dataset.ecm)];if(!a)return;
      e.preventDefault();writeTo(a);
    };
    doc.addEventListener('click',go);
    doc.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' ')go(e)});
  },{once:true});
}
// Opens the compose window for one address (from the open message's account, else the selected account).
function writeTo(a){
  a=String(a||'').trim();if(!EMOK.test(a))return;
  const m=M.find(x=>x.id===S.sel),ok=k=>!!A[k]&&A[k].p!=='rss',acc=m&&ok(m.a)?m.a:ok(S.a)?S.a:'';
  if(cp.classList.contains('show'))leaveCompose();
  openCompose({account:acc,to:a});
}
$('#read').addEventListener('click',e=>{const b=e.target.closest('.ecs[data-to]');if(b)writeTo(b.dataset.to)});
function all(){bars();list();read()}
document.addEventListener('click',e=>{const t=e.target.closest('[data-f],[data-a],[data-id]');if(!t)return;const m=M.find(x=>x.id===S.sel);
if(t.dataset.f){const f=t.dataset.f;S.sel=null;S.rep=null;if(f==='rss'){if(S.f!=='rss'){S.feed=null;S.feedA=null}S.f='rss';if(!(S.sa.length>0&&S.sa.every(k=>A[k]&&A[k].p==='rss')))setSel([]);loadFeeds()}else{if(S.f==='rss'&&S.sa.length>0&&S.sa.every(k=>A[k]&&A[k].p==='rss'))setSel([]);S.f=f}}
else if(t.dataset.id){const id=+t.dataset.id;S.rep=null;if(S.sel===id)S.sel=null;else{const wasU=M[id].u;S.pin=wasU?id:null;S.sel=id;M[id].u=false;openReal(M[id],wasU)}}
else if(t.classList.contains('acc')){const k=t.dataset.a;S.sel=null;setSel(!k||k==='all'?[]:(S.sa.includes(k)?S.sa.filter(x=>x!==k):[...S.sa,k]));if(S.sa.length>0&&S.sa.every(x=>A[x]&&A[x].p==='rss')){if(S.f!=='rss'){S.feed=null;S.feedA=null}S.f='rss';loadFeeds()}else if(S.f==='rss')S.f='all'}
else{const a=t.dataset.a;
if(m&&m.real){
  if(a==='reply'||a==='all'||a==='fwd'){replyReal(a);return}
  if(a==='del'||a==='spam'){moveReal(m,a==='spam'&&m.f==='spam'?'inbox':a==='spam'?'spam':'trash');return}
  if(a==='openlink'){const u=String(m.link||'').replace(/^http:\/\//i,'https://');if(/^https:\/\//i.test(u))navigate(u,true);return}
  if(a==='send')return
  if(a==='loadimg'){loadImages(m);return}
  if(a==='saveatt'){saveAtt(m,+t.dataset.i);return}
  if(a==='savesender'){toggleSaved(t);return}
}
if(a==='readall'){const us=vis(S.f==='rss'?'all':S.f).filter(x=>x.u);us.forEach(x=>x.u=false);pushRead(us,true)}
if(a==='unread'&&m){m.u=true;pushRead([m],false);S.sel=null}
if(a==='del'&&m){m.f='trash';S.sel=null}
if(a==='spam'&&m){m.f='spam';S.sel=null}
if(a==='reply')S.rep='Reply to '+m.from;if(a==='all')S.rep='Reply all';if(a==='fwd')S.rep='Forward';
if(a==='send'){M.push({id:M.length,a:m.a,from:'Me',subj:'Re: '+m.subj,body:'(sent)',age:0,u:false,f:'sent'});S.rep=null}}
all()});
$('#q').oninput=e=>{S.q=e.target.value;list();$('#sbtn').classList.toggle('has',!!S.q)};
const mk=()=>{$('#main').className='main '+(S.l?'stack':'side');['l0','l1'].forEach((k,i)=>$('#'+k).classList.toggle('on',S.l==i||(!S.l&&i==0)));['s0','s1'].forEach((k,i)=>$('#'+k).classList.toggle('on',S.sort==i));list()};
$('#s0').onclick=()=>{S.sort=0;mk()};$('#s1').onclick=()=>{S.sort=1;mk()};$('#l0').onclick=()=>{S.l=0;mk()};$('#l1').onclick=()=>{S.l=1;mk()};
$('#sb').onclick=e=>{e.stopPropagation();$('#menu').classList.toggle('show')};document.addEventListener('click',e=>{if(!e.target.closest('.set'))$('#menu').classList.remove('show')});
const TN={Blue:215,Green:140,Purple:270,Orange:25,Pink:330,Teal:180,Red:355,Yellow:48},R=document.documentElement;
$('#sw').innerHTML='<button data-tn="" title="Default" style="background:var(--mu)"></button>'+Object.entries(TN).map(([n,h])=>`<button data-tn="${h}" title="${n}" style="background:hsl(${h} 70% 50%)"></button>`).join('')+'<label class="cs" title="Custom colour"><input type="color" id="tcust" value="#4f8cff"></label>';
const hexHue=x=>{const n=parseInt(x.slice(1),16),r=(n>>16&255)/255,g=(n>>8&255)/255,b=(n&255)/255,mx=Math.max(r,g,b),mn=Math.min(r,g,b),d=mx-mn;if(!d)return null;let h=mx===r?((g-b)/d)%6:mx===g?(b-r)/d+2:(r-g)/d+4;return Math.round((h*60+360)%360)};
function csUi(){const i=$('#tcust');if(!i)return;i.parentNode.style.background=S.tcol||'conic-gradient(red,yellow,lime,aqua,blue,magenta,red)';i.parentNode.classList.toggle('set',!!S.tcol);if(S.tcol)i.value=S.tcol}
function theme(){csUi();const dk=S.th==='dark'||(S.th==='sys'&&matchMedia('(prefers-color-scheme:dark)').matches),h=S.tint;
S.th==='sys'?R.removeAttribute('data-theme'):R.setAttribute('data-theme',S.th);R.classList.toggle('lt',!dk);
const V=h==null?{}:dk?{'--bg':`hsl(${h} 18% 8%)`,'--sf':`hsl(${h} 14% 12%)`,'--hv':`hsl(${h} 14% 18%)`,'--rd':`hsl(${h} 14% 10%)`,'--ur':`hsl(${h} 14% 12%)`,'--bd':`hsl(${h} 12% 22%)`,'--ac':`hsl(${h} 90% 76%)`,'--acb':`hsl(${h} 45% 28%)`}:{'--bg':`hsl(${h} 40% 96%)`,'--sf':'#fff','--sft':`hsl(${h} 45% 93%)`,'--hv':`hsl(${h} 35% 92%)`,'--rd':`hsl(${h} 40% 97%)`,'--ur':'#fff','--bd':`hsl(${h} 25% 87%)`,'--ac':`hsl(${h} 80% 36%)`,'--acb':`hsl(${h} 85% 90%)`};
['--bg','--sf','--sft','--hv','--rd','--ur','--bd','--ac','--acb'].forEach(p=>V[p]?R.style.setProperty(p,V[p]):R.style.removeProperty(p));
document.querySelectorAll('[data-th]').forEach(b=>b.classList.toggle('on',b.dataset.th===S.th));
document.querySelectorAll('#sw button').forEach(b=>b.classList.toggle('on',b.dataset.tn===(h==null?'':String(h))))}
$('#tcust').addEventListener('input',e=>{S.tcol=e.target.value;S.tint=hexHue(S.tcol);theme();setTimeout(saveSettings,0)});
$('#menu').addEventListener('click',e=>{const b=e.target.closest('[data-th],[data-tn]');if(!b)return;if(b.dataset.th)S.th=b.dataset.th;else{S.tint=b.dataset.tn===''?null:+b.dataset.tn;S.tcol=null}theme();setTimeout(saveSettings,0)});
matchMedia('(prefers-color-scheme:dark)').onchange=theme;
const dv=$('#dv'),mn=$('#main');
dv.onpointerdown=e=>{const st=mn.classList.contains('stack'),r=mn.getBoundingClientRect(),cs=getComputedStyle(mn),G=parseFloat(cs.getPropertyValue('--gap'))||14,P=k=>parseFloat(cs['padding'+k])||0;dv.setPointerCapture(e.pointerId);dv.classList.add('drag');
dv.onpointermove=ev=>{if(st)mn.style.setProperty('--lh',Math.min(Math.max(ev.clientY-r.top-P('Top')-G/2,90),r.height-P('Top')-P('Bottom')-G-120)+'px');else mn.style.setProperty('--lw',Math.min(Math.max(ev.clientX-r.left-P('Left')-G/2,200),r.width-P('Left')-P('Right')-G-260)+'px')};
dv.onpointerup=()=>{dv.classList.remove('drag');dv.onpointermove=null}};
dv.ondblclick=()=>{mn.style.removeProperty('--lw');mn.style.removeProperty('--lh')};
document.querySelectorAll('.acts button,#sb').forEach(b=>{const t=b.textContent.trim(),i=t.indexOf(' ');b.title=t.slice(i+1);b.innerHTML=t.slice(0,i)+'<span class="lb"> '+t.slice(i+1)+'</span>'});
const cp=$('#cp');
cfFill();
$('#cw').onclick=()=>{if(A[S.a]&&A[S.a].p!=='rss')$('#cf').value=S.a;cp.classList.add('show');$('#ct').focus();base=snap()};
const cl=()=>{abHide();if(curDraft)saveDrafts(drafts().filter(d=>d.id!==curDraft));curDraft=null;base='';cp.classList.remove('show');['#ct','#cc','#cs','#cb'].forEach(s=>$(s).value='');cctx=null;cfiles=[];renderFiles();all()};
function leaveCompose(){
  const s=snap(),id=curDraft,filled=['#ct','#cc','#cs','#cb'].some(k=>$(k).value.trim()),old=id?drafts().find(x=>x.id===id):null;
  const d={id:id||'d'+Date.now()+Math.random().toString(36).slice(2,6),a:$('#cf').value,to:$('#ct').value,cc:$('#cc').value,subj:$('#cs').value,body:$('#cb').value,bh:1,ctx:cctx,t:(old&&s===base)?old.t:Date.now()};
  const keep=filled&&(id||s!==base);
  cl();
  if(keep){saveDrafts([d].concat(drafts().filter(x=>x.id!==d.id)).slice(0,50));toast('Saved to Drafts.');all()}
}
function openDraft(id){
  const d=drafts().find(x=>x.id===id);if(!d)return;
  if(cp.classList.contains('show'))leaveCompose();
  openCompose({account:d.a,to:d.to,cc:d.cc,subject:d.subj,body:d.body,isHtml:!!d.bh,ctx:d.ctx});curDraft=id;base=snap();
}
$('#list').addEventListener('click',e=>{const r=e.target.closest('[data-draft]');if(r)openDraft(r.dataset.draft)});
$('#cx').onclick=leaveCompose;$('#cdis').onclick=cl;

// ================= rich-text compose (toolbar, emoji, tables, maximize) =================
const cb=$('#cb');
// #cb is a contenteditable <div>; .value keeps the old textarea API (it holds clean HTML).
const cbEmpty=()=>!cb.textContent.trim()&&!cb.querySelector('table,hr,img');
Object.defineProperty(cb,'value',{get(){return cbEmpty()?'':cb.innerHTML},set(v){cb.innerHTML=cleanHtml(v||'')}});
function caretStart(el){el.focus();if(el.isContentEditable){const r=document.createRange();r.setStart(el,0);r.collapse(true);const g=getSelection();g.removeAllRanges();g.addRange(r)}else el.setSelectionRange(0,0)}
const textToHtml=t=>String(t||'').split('\n').map(l=>esc(l)).join('<br>');
const OKT=new Set('A B STRONG I EM U S STRIKE DEL SPAN FONT DIV P BR UL OL LI BLOCKQUOTE TABLE THEAD TBODY TR TD TH H1 H2 H3 HR SUB SUP PRE CODE'.split(' '));
const DROPT=new Set(['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','LINK','META','TITLE','HEAD','SVG','FORM','TEMPLATE','NOSCRIPT','IMG','VIDEO','AUDIO','CANVAS','INPUT','BUTTON','TEXTAREA','SELECT']);
const OKS=/^(color|background-color|font-family|font-size|font-weight|font-style|text-decoration(-line)?|text-align|border(-[a-z-]+)?|padding(-[a-z]+)?|margin(-[a-z]+)?|width|height|min-width|border-collapse|vertical-align|line-height|white-space)$/;
// Allow-list sanitizer: used for pasted content, loaded drafts and before sending.
function cleanHtml(h){
  const doc=new DOMParser().parseFromString('<body>'+String(h||'')+'</body>','text/html');
  const walk=n=>{
    for(const c of Array.from(n.childNodes)){
      if(c.nodeType===3)continue;
      if(c.nodeType!==1){c.remove();continue}
      const t=c.tagName;
      if(DROPT.has(t)){c.remove();continue}
      walk(c);
      if(!OKT.has(t)){c.replaceWith(...Array.from(c.childNodes));continue}
      for(const a of Array.from(c.attributes)){
        const k=a.name;
        if(k==='style')continue;
        if(t==='A'&&k==='href'&&/^(https?:|mailto:)/i.test(a.value.trim()))continue;
        if((t==='TD'||t==='TH')&&(k==='colspan'||k==='rowspan'))continue;
        if(t==='FONT'&&(k==='color'||k==='face'||k==='size'))continue;
        c.removeAttribute(k);
      }
      if(c.hasAttribute('style')){
        const keep=[],st=c.style;
        for(let i=0;i<st.length;i++){const pr=st[i],v=st.getPropertyValue(pr);if(OKS.test(pr)&&!/url\(|expression|javascript|@import/i.test(v))keep.push(pr+':'+v)}
        keep.length?c.setAttribute('style',keep.join(';')):c.removeAttribute('style');
      }
      if(t==='A')c.setAttribute('rel','noopener noreferrer');
    }
  };
  walk(doc.body);return doc.body.innerHTML;
}
// The e-mail as sent: inline styles only (mail clients ignore <style>), same look as in the editor.
const wrapHtml=h=>'<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45;white-space:normal">'+
  cleanHtml(h).replace(/<blockquote(?![^>]*style=)/g,'<blockquote style="margin:6px 0;padding:2px 12px;border-left:3px solid #ccc;color:#666"').replace(/<pre(?![^>]*style=)/g,'<pre style="font-family:Consolas,\'Courier New\',monospace;background:#f4f4f4;padding:6px 8px;white-space:pre-wrap"')
  .replace(/<td(?![^>]*style=)/g,'<td style="border:1px solid #999;padding:5px 8px"').replace(/<th(?![^>]*style=)/g,'<th style="border:1px solid #999;padding:5px 8px"')+'</div>';
function htmlToText(h){
  const doc=new DOMParser().parseFromString('<body>'+String(h||'')+'</body>','text/html'),out=[];
  const BLK=new Set(['DIV','P','LI','TR','H1','H2','H3','BLOCKQUOTE','PRE','UL','OL','TABLE','HR']),nl=()=>/\n$/.test(out[out.length-1]||'');
  const w=n=>{for(const c of n.childNodes){
    if(c.nodeType===3){out.push(c.nodeValue.replace(/\u00a0/g,' '));continue}
    if(c.nodeType!==1)continue;
    const t=c.tagName;
    if(t==='BR'){out.push('\n');continue}
    if(BLK.has(t)&&out.length&&!nl())out.push('\n');
    if(t==='LI')out.push('- ');
    if(t==='HR')out.push('----------');
    w(c);
    if(t==='TD'||t==='TH')out.push('\t');
    else if(BLK.has(t)&&!nl())out.push('\n');
    if(t==='A'){const u=c.getAttribute('href');if(u&&c.textContent.trim()!==u)out.push(' ('+u+')')}
  }};
  w(doc.body);return out.join('').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}

// ---- selection handling: the toolbar's selects / colour pickers take the focus, so the caret is remembered ----
let selR=null,pendPx=0;
document.addEventListener('selectionchange',()=>{const g=getSelection();if(g.rangeCount&&cb.contains(g.anchorNode)){selR=g.getRangeAt(0).cloneRange();tbState()}});
function focusEd(){if(document.activeElement===cb)return;cb.focus();if(selR){const g=getSelection();g.removeAllRanges();g.addRange(selR)}}
const changed=()=>{if(/^(<br>|<div><br><\/div>)$/.test(cb.innerHTML))cb.innerHTML=''};
function ex(c,v=null){focusEd();document.execCommand('styleWithCSS',false,true);document.execCommand(c,false,v);fixSizes();changed()}
function fixSizes(){cb.querySelectorAll('font[size="7"]').forEach(f=>{const sp=document.createElement('span');sp.style.fontSize=(pendPx||14)+'px';while(f.firstChild)sp.appendChild(f.firstChild);f.replaceWith(sp)})}
cb.addEventListener('input',()=>{fixSizes();changed()});
const ctb=$('#ctb'),tpop=$('#tpop');
ctb.addEventListener('mousedown',e=>{if(!e.target.closest('select,input'))e.preventDefault()});
function tbState(){
  ctb.querySelectorAll('[data-cmd]').forEach(b=>{let on=false;try{on=/^(bold|italic|underline|strikeThrough|subscript|superscript|insertUnorderedList|insertOrderedList|justifyLeft|justifyCenter|justifyRight|justifyFull)$/.test(b.dataset.cmd)&&document.queryCommandState(b.dataset.cmd)}catch(e){}b.classList.toggle('on',on)});
  $('#ttb').hidden=!curCell();
  tbSync();
}
const curCell=()=>{const n=selR&&selR.startContainer,e=n&&(n.nodeType===1?n:n.parentElement),c=e&&e.closest?e.closest('td,th'):null;return c&&cb.contains(c)?c:null};
function setSize(px){pendPx=px;focusEd();document.execCommand('styleWithCSS',false,false);document.execCommand('fontSize',false,'7');fixSizes();document.execCommand('styleWithCSS',false,true);changed()}
ctb.querySelectorAll('#tbf option,#tbs option,#tbp option').forEach(o=>{o.dataset.k=o.parentNode.id==='tbf'?o.value.split(',')[0].trim().toLowerCase():o.value});
let pend=null;
function setOpt(sel,key,label){
  let o=[...sel.options].find(x=>x.dataset.k===key&&!x.dataset.tmp);
  if(!o){o=sel.querySelector('option[data-tmp]');if(!o){o=document.createElement('option');o.dataset.tmp='1';o.hidden=true;sel.appendChild(o)}o.dataset.k=key;o.value='';o.textContent=label}
  o.selected=true;
}
// Shows what is really at the caret / selection: paragraph style, font and size.
function tbSync(){
  const n=selR&&selR.startContainer;let el=n&&(n.nodeType===1?n:n.parentElement);
  if(!el||!(el===cb||cb.contains(el)))el=cb;
  const cs=getComputedStyle(el);
  const px=pend&&pend.px||Math.round(parseFloat(cs.fontSize))||14,fam=pend&&pend.font||(cs.fontFamily.split(',')[0]||'').replace(/["']/g,'').trim();
  setOpt($('#tbs'),String(px),String(px));
  setOpt($('#tbf'),fam.toLowerCase(),fam||'Font');
  let b='div';try{b=(document.queryCommandValue('formatBlock')||'').toLowerCase().replace(/[<>]/g,'')}catch(e){}
  setOpt($('#tbp'),/^(h1|h2|h3|blockquote|pre)$/.test(b)?b:'div','Normal');
}
['mouseup','keydown'].forEach(k=>cb.addEventListener(k,()=>{pend=null}));
cb.addEventListener('input',()=>{pend=null});
$('#tbf').onchange=e=>{if(e.target.value){pend={...(pend||{}),font:e.target.selectedOptions[0].textContent};ex('fontName',e.target.value)}focusEd()};
$('#tbs').onchange=e=>{if(e.target.value){pend={...(pend||{}),px:+e.target.value};setSize(+e.target.value)}focusEd()};
$('#tbp').onchange=e=>{if(e.target.value)ex('formatBlock',e.target.value);pend=null;focusEd();tbSync()};
$('#tbfc').addEventListener('input',e=>{$('#tbAf').style.borderBottomColor=e.target.value});
$('#tbfc').addEventListener('change',e=>{$('#tbAf').style.borderBottomColor=e.target.value;ex('foreColor',e.target.value)});
$('#tbbc').addEventListener('input',e=>{$('#tbAh').style.borderBottomColor=e.target.value});
$('#tbbc').addEventListener('change',e=>{$('#tbAh').style.borderBottomColor=e.target.value;ex('hiliteColor',e.target.value)});
$('#ttc').addEventListener('change',e=>{const c=curCell();if(c)c.style.backgroundColor=e.target.value;changed()});
// emoji
const EMOJI=Array.from('😀😃😄😁😆😅😂🤣😊😇🙂🙃😉😌😍🥰😘😗😙😚😋😛😜🤪😝🤑🤗🤭🤫🤔🤐🤨😐😑😶😏😒🙄😬😮‍💨🤥😌😔😪🤤😴😷🤒🤕🤢🤮🥵🥶🥴😵🤯🤠🥳😎🤓🧐😕😟🙁☹️😮😯😲😳🥺😦😧😨😰😥😢😭😱😖😣😞😓😩😫🥱😤😡😠🤬😈👿💀☠️💩🤡👻👽🤖🎃😺😸😹😻😼😽🙀😿😾👋🤚🖐️✋🖖👌🤌✌️🤞🤟🤘🤙👈👉👆👇☝️👍👎✊👊🤛🤜👏🙌👐🤲🤝🙏✍️💪🧠👀❤️🧡💛💚💙💜🖤🤍💔❣️💕💞💓💗💖💘💝✨⭐🌟💫🔥💥🎉🎊🎁🏆🥇🎯✅❌⚠️❓❗💡📌📎📅📧✉️📞💻📱🕐☕🍕🍔🍟🍰🍺🍷🌞🌙🌈☀️⛅🌧️❄️🌹🌸🌳🐶🐱🐭🐻🦊🐼🦁🚗✈️🚀🏠');
function popAt(btn){const r=btn.getBoundingClientRect(),w=ctb.getBoundingClientRect();tpop.hidden=false;tpop.style.left=Math.max(0,Math.min(r.left-w.left,w.width-tpop.offsetWidth-6))+'px'}
let popK='';
function showPop(k,btn){
  if(!tpop.hidden&&popK===k){tpop.hidden=true;return}
  popK=k;
  if(k==='emo'){tpop.innerHTML='<div class="em">'+EMOJI.map(x=>'<button type="button" data-emo="'+x+'">'+x+'</button>').join('')+'</div>'}
  else if(k==='tab'){tpop.innerHTML='<div class="tg">'+'<i></i>'.repeat(64)+'</div><div class="tgl">Insert table</div>'}
  else if(k==='link'){tpop.innerHTML='<div class="lk"><input id="tlu" placeholder="https://" spellcheck="false" autocomplete="off"><button type="button" class="snd" id="tlo">Insert</button></div>'}
  popAt(btn);if(k==='link')setTimeout(()=>$('#tlu').focus(),0);
}
$('#tbemo').onclick=e=>showPop('emo',e.currentTarget);$('#tbtab').onclick=e=>showPop('tab',e.currentTarget);$('#tblink').onclick=e=>showPop('link',e.currentTarget);
document.addEventListener('mousedown',e=>{if(!tpop.hidden&&!e.target.closest('#tpop,#tbemo,#tbtab,#tblink'))tpop.hidden=true});
tpop.addEventListener('mousedown',e=>{if(!e.target.closest('input'))e.preventDefault()});
tpop.addEventListener('mouseover',e=>{const i=e.target.closest('.tg i');if(!i)return;const g=[...tpop.querySelectorAll('.tg i')],k=g.indexOf(i),r=k>>3,c=k&7;g.forEach((x,j)=>x.classList.toggle('on',(j>>3)<=r&&(j&7)<=c));tpop.querySelector('.tgl').textContent=(c+1)+' columns × '+(r+1)+' rows'});
function insertTable(cols,rows){
  const td='<td style="border:1px solid #999;padding:5px 8px;min-width:36px"><br></td>',row='<tr>'+td.repeat(cols)+'</tr>';
  focusEd();document.execCommand('insertHTML',false,'<table style="border-collapse:collapse;border:1px solid #999"><tbody>'+row.repeat(rows)+'</tbody></table><br>');changed();
}
const normUrl=u=>{u=u.trim();if(!u)return'';if(/^mailto:/i.test(u))return u;if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u))return'mailto:'+u;if(!/^https?:\/\//i.test(u))u='https://'+u;try{return new URL(u).href}catch(e){return''}};
function insertLink(){
  const u=normUrl($('#tlu').value);if(!u){$('#tlu').focus();return}
  focusEd();
  if(getSelection().isCollapsed)document.execCommand('insertHTML',false,'<a href="'+esc(u)+'">'+esc(u.replace(/^mailto:/,''))+'</a>&nbsp;');
  else document.execCommand('createLink',false,u);
  tpop.hidden=true;changed();
}
tpop.addEventListener('click',e=>{
  const em=e.target.closest('[data-emo]');if(em){focusEd();document.execCommand('insertText',false,em.dataset.emo);return}
  if(e.target.closest('.tg i')){const g=[...tpop.querySelectorAll('.tg i')],k=g.indexOf(e.target);tpop.hidden=true;insertTable((k&7)+1,(k>>3)+1);return}
  if(e.target.closest('#tlo'))insertLink();
});
tpop.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.id==='tlu'){e.preventDefault();insertLink()}if(e.key==='Escape'){tpop.hidden=true;focusEd()}});
// table tools
function tableOp(op){
  const c=curCell();if(!c)return;const tr=c.parentElement,tb=c.closest('table'),idx=c.cellIndex;
  const mk=src=>{const n=document.createElement(src.tagName);n.setAttribute('style',src.getAttribute('style')||'');n.innerHTML='<br>';n.style.backgroundColor='';return n};
  if(op==='addrow'){const n=tr.cloneNode(false);[...tr.cells].forEach(x=>n.appendChild(mk(x)));tr.after(n)}
  else if(op==='addcol'){[...tb.rows].forEach(r=>{const x=r.cells[Math.min(idx,r.cells.length-1)];if(x)x.after(mk(x))})}
  else if(op==='delrow'){if(tb.rows.length<=1)tb.remove();else tr.remove()}
  else if(op==='delcol'){if(tr.cells.length<=1)tb.remove();else[...tb.rows].forEach(r=>r.cells[idx]&&r.cells[idx].remove())}
  else if(op==='deltab')tb.remove();
  selR=null;tbState();changed();
}
// buttons
ctb.addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.cmd)ex(b.dataset.cmd);
  else if(b.dataset.fmt)ex('formatBlock',b.dataset.fmt);
  else if(b.dataset.tt)tableOp(b.dataset.tt);
  tbState();
});
// paste: keep the formatting, drop everything dangerous; files dropped on the window become attachments
cb.addEventListener('paste',e=>{
  const d=e.clipboardData;if(!d)return;
  const files=Array.from(d.files||[]);if(files.length&&!d.getData('text/plain')){e.preventDefault();addFiles(files);return}
  e.preventDefault();const h=d.getData('text/html');
  if(h)document.execCommand('insertHTML',false,cleanHtml(h));else document.execCommand('insertText',false,d.getData('text/plain'));
});
cp.addEventListener('dragover',e=>{if(e.dataTransfer&&Array.from(e.dataTransfer.types||[]).includes('Files'))e.preventDefault()});
cp.addEventListener('drop',e=>{if(e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files.length){e.preventDefault();addFiles(e.dataTransfer.files)}});
cb.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();$('#csend').click()}});
// ---- maximize: the compose window takes the place of the reading pane / calendar ----
let cmaxPref=!!ls('ec.cmax',false);
function fitMax(){
  if(!cp.classList.contains('max'))return;
  const r=$('#read').getBoundingClientRect();
  if(r.width<200||r.height<200){cp.classList.remove('max');clearFit();return}
  Object.assign(cp.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px',right:'auto',bottom:'auto'});abFit();
}
function clearFit(){['left','top','width','height','right','bottom'].forEach(k=>cp.style[k]='');abFit()}
function setMax(on,save=true){
  cmaxPref=on;if(save)lw('ec.cmax',on);
  cp.classList.toggle('max',on);on?fitMax():clearFit();
  const b=$('#cmax');b.title=b.ariaLabel=on?'Restore':'Maximize';b.classList.toggle('on',on);
}
$('#cmax').onclick=()=>setMax(!cp.classList.contains('max'));
new MutationObserver(()=>{
  const show=cp.classList.contains('show'),mx=cp.classList.contains('max');
  if(show)setTimeout(tbSync,0);
  if(show&&cmaxPref&&!mx){cp.classList.add('max');fitMax();$('#cmax').title='Restore'}
  else if(!show&&mx){cp.classList.remove('max');clearFit()}
}).observe(cp,{attributes:true,attributeFilter:['class']});
tbSync();
new ResizeObserver(fitMax).observe($('#read'));addEventListener('resize',fitMax);

// ================= address book: slides out to the left of the compose window =================
// Recent = people you wrote to (plus your saved ones), Saved = addresses you starred, Senders = people who wrote to you.
const savedAB=()=>ls('ec.saved',[]),recentAB=()=>ls('ec.recent',[]);
let abTab='recent',abTarget='#ct';
function abParse(str){
  const out=[],re=/(?:"?([^"<,;]*?)"?\s*)?<([^>\s]+@[^>\s]+)>|([^\s,;<>"]+@[^\s,;<>"]+)/g;let m;
  while((m=re.exec(str||''))){out.push({a:(m[2]||m[3]).toLowerCase(),n:(m[1]||'').trim()})}
  return out;
}
function abData(){
  const own=new Set(Object.values(A).map(v=>String(v.e||'').toLowerCase())),names=new Map(),saved=savedAB();
  const rows=M.filter(m=>m.real&&m.f!=='rss').slice().sort((x,y)=>(y.ts||0)-(x.ts||0));
  const senders=[],sent=[],seenS=new Set(),seenT=new Set();
  for(const m of rows){
    if(m.f==='sent'){
      for(const p of abParse(m.to)){if(p.n&&!names.has(p.a))names.set(p.a,p.n);if(!seenT.has(p.a)){seenT.add(p.a);sent.push(p.a)}}
    }else if(m.f!=='spam'&&m.f!=='trash'&&m.fa){
      const a=String(m.fa).toLowerCase();
      if(m.from&&m.from!==m.fa&&!names.has(a))names.set(a,m.from);
      if(!own.has(a)&&!seenS.has(a)){seenS.add(a);senders.push(a)}
    }
  }
  saved.forEach(x=>{if(x.n)names.set(x.a,x.n)});
  const mk=a=>({a,n:names.get(a)||''}),seenR=new Set(),recent=[];
  for(const a of recentAB().map(x=>x.a).concat(sent,saved.map(x=>x.a))){if(!seenR.has(a)){seenR.add(a);recent.push(mk(a))}}
  return{recent,saved:saved.map(x=>mk(x.a)),senders:senders.map(mk)};
}
function abRender(){
  const d=abData(),q=($('#abq').value||'').trim().toLowerCase(),sv=new Set(savedAB().map(x=>x.a));
  const cur=new Set(abParse($(abTarget).value).map(x=>x.a)),list=d[abTab].filter(x=>!q||(x.a+' '+x.n).toLowerCase().includes(q));
  document.querySelectorAll('#ab .abt button').forEach(b=>b.classList.toggle('on',b.dataset.t===abTab));
  const empty=abTab==='saved'?'Nothing saved yet. Press the star in front of an address to keep it here.':abTab==='recent'?'People you send mail to show up here.':'People who have written to you show up here.';
  $('#abl').innerHTML=list.length?list.slice(0,200).map(x=>{const on=sv.has(x.a);return `<div class="abr${cur.has(x.a)?' in':''}" data-a="${esc(x.a)}" data-n="${esc(x.n)}"><button class="abs${on?' on':''}" data-save="1" title="${on?'Remove from saved':'Save this address'}">${on?'\u2605':'\u2606'}</button><span class="abx"><span class="abn">${esc(x.n||x.a)}</span>${x.n?`<span class="aba">${esc(x.a)}</span>`:''}</span></div>`}).join(''):`<div class="abe">${q?'No match.':empty}</div>`;
}
function abShow(t){abTarget=t;if(!cp.classList.contains('show'))return;abFit();$('#ab').classList.add('show');abRender()}
function abHide(){$('#ab').classList.remove('show')}
function abRemember(list){
  const r=recentAB(),now=Date.now();
  list.forEach(x=>{const a=(abParse(x)[0]||{a:String(x).trim().toLowerCase()}).a;if(!a.includes('@'))return;const i=r.findIndex(y=>y.a===a);if(i>=0)r.splice(i,1);r.unshift({a,t:now})});
  lw('ec.recent',r.slice(0,100));
}
['#ct','#cc'].forEach(s=>{$(s).addEventListener('focus',()=>abShow(s));$(s).addEventListener('input',()=>{if($('#ab').classList.contains('show'))abRender()})});
['#cf','#cs','#cb'].forEach(s=>$(s).addEventListener('focus',abHide));
// Pressing anywhere except the book, To or Cc closes it.
document.addEventListener('pointerdown',e=>{if(!$('#ab').classList.contains('show'))return;if(e.target.closest('#ab,#ct,#cc'))return;abHide()},true);
$('#ab').addEventListener('mousedown',e=>{if(!e.target.closest('#abq'))e.preventDefault()});
$('#abq').addEventListener('input',abRender);
// The address book is exactly as tall as the compose window beside it (also while that is resized).
const abFit=()=>{if(cp.classList.contains('show')&&cp.offsetHeight){const a=$('#ab'),r=cp.getBoundingClientRect();a.style.height=cp.offsetHeight+'px';if(cp.classList.contains('max')){a.style.right=(innerWidth-r.left+12)+'px';a.style.bottom=(innerHeight-r.bottom)+'px'}else{a.style.right='';a.style.bottom=''}}};
new ResizeObserver(abFit).observe(cp);
$('#ab').addEventListener('click',e=>{
  const t=e.target.closest('.abt button');if(t){abTab=t.dataset.t;abRender();return}
  const r=e.target.closest('.abr');if(!r)return;
  const a=r.dataset.a,n=r.dataset.n;
  if(e.target.closest('[data-save]')){
    const s=savedAB(),i=s.findIndex(x=>x.a===a);if(i<0)s.unshift({a,n});else s.splice(i,1);
    lw('ec.saved',s);abRender();return;
  }
  const inp=$(abTarget),toks=inp.value.split(/[;,]/).map(x=>x.trim()).filter(Boolean);
  if(!toks.some(x=>x.toLowerCase()===a||(abParse(x)[0]&&abParse(x)[0].a===a)))toks.push(a);
  inp.value=toks.join(', ')+', ';abRender();
});
$('#csend').onclick=()=>{if(realMode){sendReal();return}const to=$('#ct').value.trim();if(!to){$('#ct').focus();return}M.push({id:M.length,a:$('#cf').value,from:'To: '+to,subj:$('#cs').value||'(no subject)',body:htmlToText($('#cb').value),age:0,u:false,f:'sent'});cl();S.f='sent';S.sel=null;all()};
const BG=['radial-gradient(90% 50% at 15% 105%,#1f5f3a 0 62%,#0000 63%),radial-gradient(100% 55% at 85% 108%,#2e7d4f 0 62%,#0000 63%),radial-gradient(40px 40px at 75% 22%,#fff7c2 0 70%,#0000 100%),linear-gradient(#86c5e8,#d7efe0 65%)','radial-gradient(120% 45% at 50% 112%,#0e2a3d 0 60%,#0000 61%),radial-gradient(70% 55% at 25% 100%,#274b63 0 60%,#0000 61%),radial-gradient(70% 60% at 80% 100%,#335f78 0 60%,#0000 61%),linear-gradient(#f6b88a,#a7c4d9 60%,#3d6b86)','radial-gradient(60% 70% at 10% 100%,#0f3d2a 0 60%,#0000 61%),radial-gradient(70% 80% at 90% 100%,#14502f 0 60%,#0000 61%),radial-gradient(50% 50% at 50% 105%,#1c6a3c 0 60%,#0000 61%),linear-gradient(#cfe8c5,#7fb77e)','radial-gradient(100% 45% at 30% 108%,#8a4b2a 0 60%,#0000 61%),radial-gradient(100% 50% at 90% 108%,#b36a3a 0 60%,#0000 61%),radial-gradient(30px 30px at 70% 30%,#fff2c8 0 70%,#0000 100%),linear-gradient(#ffd7a1,#f29e6b 70%)'];
let BGU=null,BGT='',BGBUSY=false,BGTRIED=false;
// Wallpapers: the engine downloads a picture of the chosen type (nature, games, science, astronomy, vehicles, anime,
// ruins, monuments ...) in the best quality available (4K first), keeps it on disk and hands it over as a data: URL,
// because the page may not load remote images. A new one is fetched once a day, when the type is changed and when
// "New" is pressed. The one on disk is shown right away at start, so it also works offline; if a fetch fails it stays.
let BGDAYV='',BGAT=0,BGREADY=false,BGCAT='bing'; // pictures saved by older versions were Bing ones
// The picture is also kept in this page's IndexedDB (a few ms to read) so it is there at once when the page opens.
const idbo=()=>new Promise((ok,no)=>{const r=indexedDB.open('ec',1);r.onupgradeneeded=()=>r.result.createObjectStore('kv');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
const idbGet=async k=>{try{const d=await idbo();return await new Promise(ok=>{const q=d.transaction('kv').objectStore('kv').get(k);q.onsuccess=()=>ok(q.result);q.onerror=()=>ok(null)})}catch(e){return null}};
const idbSet=async(k,v)=>{try{const d=await idbo();d.transaction('kv','readwrite').objectStore('kv').put(v,k)}catch(e){}};
const bgKeep=()=>{if(BGU)idbSet('bg',{u:BGU,t:BGT,d:BGDAYV,c:BGCAT})};
const bgDay=()=>new Date().toLocaleDateString('en-CA');
const bgCatLabel=c=>{const o=document.querySelector('#bgcat option[value="'+c+'"]');return o?o.textContent.replace(/^\S+\s/,''):c};
async function bgnew(manual){
  if(BGBUSY)return;BGBUSY=true;BGAT=Date.now();$('#bgnew').classList.add('busy');
  const cat=S.bgc||'nature';let got=false;
  try{const r=await rpc('wallpaper_new',{cat,day:bgDay()});if(r&&r.ok&&r.result&&r.result.data_url){BGU=r.result.data_url;BGT=r.result.title||'';BGDAYV=bgDay();BGCAT=r.result.cat||cat;got=true;bgKeep()}}catch(e){}
  BGBUSY=false;$('#bgnew').classList.remove('busy');bgset();
  if(!got&&manual&&realMode)toast(BGU?'Could not get a new wallpaper (offline?). Keeping the current one.':'Could not get a wallpaper (offline?).');
  // the type was changed while this one was loading: get one of the new type now
  if(got&&S.bg&&BGCAT!==S.bgc)bgnew(false);
}
// Loads the wallpaper kept on disk once, then (if it is not from today, or is of another type) asks for a new one.
async function bgLoad(){
  BGTRIED=true;
  const c=await idbGet('bg');
  if(c&&c.u){BGU=c.u;BGT=c.t||'';BGDAYV=c.d||'';BGCAT=c.c||'bing';BGREADY=true;bgset();bgDaily();return}
  try{const r=await rpc('wallpaper_cached',{});if(r&&r.ok&&r.result&&r.result.data_url){BGU=r.result.data_url;BGT=r.result.title||'';BGDAYV=r.result.day||'';BGCAT=r.result.cat||'bing';bgKeep()}}catch(e){}
  BGREADY=true;bgset();bgDaily();
}
// A new picture each day, also when the browser stays open overnight; after a failed try, again after 10 minutes.
function bgDaily(){if(!S.bg||BGBUSY||(BGDAYV===bgDay()&&BGCAT===S.bgc)||Date.now()-BGAT<6e5)return;bgnew(false)}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)bgDaily()});
setInterval(bgDaily,6e4*30);
// A tiny, already-blurred and darkened copy of the wallpaper (CSS variable --wpb). The dialogs use it as their
// "frosted glass" background, so they look like glass without any live backdrop blur (which left artifacts).
let WPK='',WPA=0;
function wpBlur(){
  const r=document.documentElement.style;
  if(!(S.bg&&BGU)){r.removeProperty('--wpb');r.removeProperty('--wpp');WPK='';return}
  const k=BGU.length+BGU.slice(-48);
  if(k===WPK)return;
  WPK=k;
  const im=new Image();
  im.onload=()=>{try{
    WPA=im.naturalWidth/im.naturalHeight||0;
    const w1=480,h1=Math.max(1,Math.round(w1*im.naturalHeight/im.naturalWidth));
    const c1=document.createElement('canvas');c1.width=w1;c1.height=h1;
    const g1=c1.getContext('2d');g1.imageSmoothingQuality='high';g1.drawImage(im,0,0,w1,h1);
    const w=64,h=Math.max(1,Math.round(w*h1/w1));
    const c=document.createElement('canvas');c.width=w;c.height=h;
    const g=c.getContext('2d');g.imageSmoothingQuality='high';g.drawImage(c1,0,0,w,h);
    g.fillStyle='rgba(0,0,0,.62)';g.fillRect(0,0,w,h); // same dimming as the layer behind a dialog
    // the cards (lists, reading pane, Unread / Read) get a lightly blurred copy at about half the screen size
    const pw=960,ph=Math.max(1,Math.round(pw*im.naturalHeight/im.naturalWidth));
    const c2=document.createElement('canvas');c2.width=pw;c2.height=ph;
    const g2=c2.getContext('2d');g2.imageSmoothingQuality='high';g2.drawImage(im,0,0,pw,ph);
    const c3=document.createElement('canvas');c3.width=pw;c3.height=ph;
    const g3=c3.getContext('2d');g3.drawImage(c2,0,0);g3.filter='blur(2.5px)';g3.drawImage(c2,0,0); // the sharp copy underneath keeps the edges solid
    if(k===WPK){r.setProperty('--wpb','url("'+c.toDataURL('image/jpeg',.85)+'")');r.setProperty('--wpp','url("'+c3.toDataURL('image/jpeg',.9)+'")')}
  }catch(e){}};
  im.src=BGU;
}
function bgset(){
  if(typeof FR!=='undefined'&&FR){document.body.classList.remove('bgon');const e0=$('#bgl');e0.style.backgroundImage='none';e0.classList.remove('pic');return}
  // while the picture on disk is still being read, the page looks like "no wallpaper" (no gradient flash, no glass panes)
  const wait=!!S.bg&&!BGU; // until the real picture is there the page looks like "wallpaper off" (no stand-in picture)
  document.body.classList.toggle('bgon',!!S.bg&&!wait);
  const el=$('#bgl'),show=u=>{el.style.backgroundImage=`url("${u}")`;el.classList.add('pic')};
  if(!S.bg){el.style.backgroundImage='none';el.classList.remove('pic')}
  else if(BGU)show(BGU);
  else if(wait){el.classList.remove('pic');el.style.backgroundImage='none';if(!BGTRIED)bgLoad()}
  else{el.classList.remove('pic');el.style.backgroundImage=BG[Math.floor(Date.now()/864e5)%BG.length]}
  $('#bgnew').title=BGT?'Another '+bgCatLabel(S.bgc)+' wallpaper (now: '+BGT+')':'Pick another '+bgCatLabel(S.bgc)+' wallpaper';
  document.querySelectorAll('[data-bg]').forEach(b=>b.classList.toggle('on',(b.dataset.bg==='1')===!!S.bg));
  $('#bgcat').value=S.bgc;
  if(S.bg&&BGU)bgDaily();
  wpBlur();
}
try{localStorage.removeItem('ec.bg')}catch(e){} // older versions kept the picture here, which can fill the quota
$('#bgnew').addEventListener('click',()=>{S.bg=1;BGTRIED=true;BGREADY=true;bgset();bgnew(true);setTimeout(saveSettings,0)});
$('#menu').addEventListener('click',e=>{const b=e.target.closest('[data-bg]');if(b){S.bg=b.dataset.bg==='1'?1:0;bgset();setTimeout(saveSettings,0)}});
// Picking a type downloads a picture of that type right away.
$('#bgcat').addEventListener('change',e=>{S.bgc=e.target.value;S.bg=1;BGTRIED=true;BGREADY=true;bgset();bgnew(true);setTimeout(saveSettings,0)});
// ================= calendar (shown in the reading pane while no mail is open) =================
// Local events live in the engine (calendar.sqlite) and are repeated here with the real time zone.
// Account events (Gmail, Outlook) are read-only copies kept by the engine, so everything works offline.
S.cnotif=1;
const LOCAL_COLOR='#8a8f98';
const CAL={y:new Date().getFullYear(),m:new Date().getMonth(),sel:null,loc:[],rem:[],acc:{},ok:false,err:false,dev:false,sig:'',busy:false,from:0,to:0,vis:[]};
const p2=n=>String(n).padStart(2,'0');
const ymd=d=>d.getFullYear()+'-'+p2(d.getMonth()+1)+'-'+p2(d.getDate());
const ldate=s=>{const[a,b,c]=String(s).split('-').map(Number);return new Date(a,b-1,c)};
const ltime=(s,t)=>{const d=ldate(s);if(t){const[h,m]=t.split(':').map(Number);d.setHours(h,m,0,0)}return d};
const addD=(d,n)=>{const x=new Date(d);x.setDate(x.getDate()+n);return x};
const sod=d=>new Date(d.getFullYear(),d.getMonth(),d.getDate());
const h24=d=>p2(d.getHours())+':'+p2(d.getMinutes());
const clock=d=>d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
const calHide=()=>new Set(ls('ec.calhide',[]));
const legOn=()=>ls('ec.callegend',1)!==0; // the legend under the month grid (click a name there to hide one calendar)
// ---- public holidays of the user's country (the engine downloads them; "Holidays" in the legend, white dots) ----
const HOL={on:ls('ec.hol',1)!==0,cc:ls('ec.holcc',''),items:[],got:''};
const TZC={Tunis:'TN',Algiers:'DZ',Cairo:'EG',Casablanca:'MA',Tripoli:'LY',Lagos:'NG',Nairobi:'KE',Johannesburg:'ZA',Accra:'GH',Addis_Ababa:'ET',Dakar:'SN',Khartoum:'SD',Abidjan:'CI',Kinshasa:'CD',Luanda:'AO',Dar_es_Salaam:'TZ',Kampala:'UG',
  Paris:'FR',Berlin:'DE',London:'GB',Madrid:'ES',Rome:'IT',Lisbon:'PT',Amsterdam:'NL',Brussels:'BE',Zurich:'CH',Vienna:'AT',Stockholm:'SE',Oslo:'NO',Copenhagen:'DK',Helsinki:'FI',Warsaw:'PL',Prague:'CZ',Budapest:'HU',Athens:'GR',Istanbul:'TR',Moscow:'RU',Kiev:'UA',Kyiv:'UA',Dublin:'IE',Bucharest:'RO',Sofia:'BG',Belgrade:'RS',Zagreb:'HR',
  Dubai:'AE',Riyadh:'SA',Qatar:'QA',Kuwait:'KW',Baghdad:'IQ',Tehran:'IR',Karachi:'PK',Kolkata:'IN',Calcutta:'IN',Dhaka:'BD',Bangkok:'TH',Jakarta:'ID',Singapore:'SG',Kuala_Lumpur:'MY',Manila:'PH',Hong_Kong:'HK',Shanghai:'CN',Tokyo:'JP',Seoul:'KR',Beirut:'LB',Amman:'JO',Jerusalem:'IL',Damascus:'SY',Muscat:'OM',Bahrain:'BH',Colombo:'LK',Kathmandu:'NP',Taipei:'TW',Ho_Chi_Minh:'VN',
  New_York:'US',Chicago:'US',Denver:'US',Los_Angeles:'US',Phoenix:'US',Anchorage:'US',Honolulu:'US',Toronto:'CA',Vancouver:'CA',Montreal:'CA',Mexico_City:'MX',Sao_Paulo:'BR',Buenos_Aires:'AR',Bogota:'CO',Lima:'PE',Santiago:'CL',Caracas:'VE',
  Sydney:'AU',Melbourne:'AU',Brisbane:'AU',Perth:'AU',Auckland:'NZ'};
// the country: what the person typed in Settings, else guessed from the time zone, else from the language's region
function holAuto(){
  try{const z=Intl.DateTimeFormat().resolvedOptions().timeZone||'',c=TZC[z.split('/').pop()];if(c)return c}catch(e){}
  const m=/[-_]([A-Za-z]{2})\b/.exec(navigator.language||'');return m?m[1].toUpperCase():''
}
const holCC=()=>HOL.cc||holAuto();
async function holLoad(){
  const cc=holCC();
  if(!HOL.on||!cc){HOL.items=[];HOL.got='';return}
  try{
    const r=await rpc('calendar_holidays',{country:cc});
    if(r&&r.ok&&r.result&&Array.isArray(r.result.items)){HOL.items=r.result.items;HOL.got=r.result.country||cc;if(calShown())calView()}
  }catch(e){}
}
function holSetUi(){
  document.querySelectorAll('[data-hol]').forEach(b=>b.classList.toggle('on',(b.dataset.hol==='1')===HOL.on));
  const i=$('#hcc');if(i){i.value=HOL.cc;i.placeholder='Auto: '+(holAuto()||'?')}
}
const calCol=c=>c==='local'?LOCAL_COLOR:c==='holiday'?'#fff':col(c);
const calName=c=>c==='local'?'Local':c==='holiday'?'Holidays'+(HOL.got?' ('+HOL.got+')':''):prof(c).name;
const calShown=()=>!M.find(x=>x.id===S.sel);
// Does an event that starts on day `sd` and repeats happen on day `d`? (same rule as the engine)
function calHits(rep,sd,un,d){
  if(d<sd||(un&&d>un))return false;
  switch(rep){case'daily':return true;case'weekly':return Math.round((d-sd)/864e5)%7===0;
    case'monthly':return d.getDate()===sd.getDate();case'yearly':return d.getDate()===sd.getDate()&&d.getMonth()===sd.getMonth();
    default:return +d===+sd}
}
// The days the view needs: the month grid, and today + 2 weeks for "Upcoming".
function calGrid(){const f=new Date(CAL.y,CAL.m,1),s=addD(f,-((f.getDay()+6)%7));return{s,e:addD(s,42)}}
function calRange(){const g=calGrid(),t=sod(new Date());return{from:new Date(Math.min(+g.s,+t)),to:new Date(Math.max(+g.e,+addD(t,32)))}}
// Every occurrence in [from,to): local events are expanded here, account events come expanded.
function calOcc(from,to){
  const out=[],hide=calHide();
  if(!hide.has('local'))for(const ev of CAL.loc){
    const sd=ldate(ev.sdate),span=Math.max(0,Math.round((ldate(ev.edate||ev.sdate)-sd)/864e5)),un=ev.until?ldate(ev.until):null;
    for(let d=addD(from,-span);d<to;d=addD(d,1)){
      if(!calHits(ev.repeat,sd,un,d))continue;
      const s=ev.all_day?d:ltime(ymd(d),ev.stime),e=ev.all_day?addD(d,span+1):ltime(ymd(addD(d,span)),ev.etime);
      if(e<=from||s>=to)continue;
      out.push({cal:'local',id:ev.id,title:ev.title,loc:ev.location,all:!!ev.all_day,s,e:e<s?s:e,raw:ev,rem:ev.remind})
    }
  }
  for(const r of CAL.rem){
    if(!A[r.account]||hide.has(r.account))continue;
    const s=r.all_day?ldate(r.sdate):new Date(r.s*1e3),e=r.all_day?ldate(r.edate):new Date(r.e*1e3);
    if(e<=from&&+e!==+s||s>=to||e<from)continue;
    out.push({cal:r.account,id:r.uid,title:r.title,loc:r.location,all:!!r.all_day,s,e,raw:r,rem:r.remind})
  }
  if(HOL.on&&!hide.has('holiday'))for(const h of HOL.items){
    const s=ldate(h.date),e=addD(s,1);
    if(e<=from||s>=to)continue;
    out.push({cal:'holiday',id:'h|'+h.date,title:h.name,loc:'',all:true,s,e,raw:null,rem:-1,hol:true})
  }
  return out.sort((a,b)=>(b.all-a.all)||(a.s-b.s)||a.title.localeCompare(b.title));
}
const calOn=(occ,d)=>{const a=+d,b=+addD(d,1);return occ.filter(o=>+o.s<b&&Math.max(+o.e,+o.s+1)>a)};
async function calLoad(){
  if(CAL.busy)return;CAL.busy=true;
  const{from,to}=calRange();
  try{
    const r=await rpc('calendar_list',{from_ts:Math.floor(from/1e3),to_ts:Math.floor(to/1e3)}),res=r&&r.ok&&r.result;
    let next;
    if(res&&Array.isArray(res.local)){CAL.dev=false;next={loc:res.local,rem:res.remote||[],acc:res.accounts||{},rs:res.reminders||{}}}
    else{CAL.dev=true;next={loc:ls('ec.calLocal',[]),rem:[],acc:{},rs:{}}}
    const fresh=!CAL.ok||CAL.err||CAL.from>+from||CAL.to<+to,sig=JSON.stringify(next);
    CAL.from=+from;CAL.to=+to;CAL.err=false;
    if(fresh||sig!==CAL.sig){CAL.sig=sig;Object.assign(CAL,next);CAL.ok=true;if(calShown())calView()}
  }catch(e){if(!CAL.err){CAL.err=true;CAL.ok=true;CAL.loc=ls('ec.calLocal',[]);if(calShown())calView()}}
  CAL.busy=false;
}
function calView(){
  const rd=$('#read');if(!rd)return;
  const{from,to}=calRange();
  if(!CAL.ok||CAL.from>+from||CAL.to<+to)calLoad();
  const g=calGrid(),today=sod(new Date()),occ=calOcc(from,to),now=new Date(),hide=calHide();CAL.vis=[];
  const wd=[0,1,2,3,4,5,6].map(i=>`<div class="wd">${esc(new Date(2024,0,1+i).toLocaleDateString(undefined,{weekday:'short'}))}</div>`).join('');
  let cells='';
  for(let i=0;i<42;i++){
    const d=addD(g.s,i),k=ymd(d),os=calOn(occ,d),cs=[...new Set(os.map(o=>o.cal))];
    cells+=`<button class="cd${d.getMonth()!==CAL.m?' out':''}${+d===+today?' today':''}${CAL.sel===k?' sel':''}" data-cd="${k}"><span class="n">${d.getDate()}</span><span class="dots">${os.slice(0,4).map(o=>`<i${o.hol?' class="hd"':''} style="background:${esc(calCol(o.cal))}"></i>`).join('')}${os.length>4?`<small>+${os.length-4}</small>`:''}</span></button>`;
    void cs;
  }
  const lg=['local',...keys().filter(k=>A[k].p!=='rss'),...(HOL.on&&HOL.items.length?['holiday']:[])].map(k=>{
    if(k==='holiday'){const off=hide.has(k);return`<button class="lg${off?' off':''}" data-cl="holiday" title="Public holidays of ${esc(HOL.got)} (click to ${off?'show':'hide'})"><i class="hd" style="background:#fff"></i>${esc(calName(k))}</button>`}
    const st=k==='local'?null:CAL.acc[k],off=hide.has(k),c=calCol(k),nm=esc(calName(k));
    if(st&&st.status==='unsupported')return`<span class="lg off na" title="${esc(st.error||'No calendar access for this account')}"><i style="background:${esc(c)}"></i>${nm}</span>`;
    if(st&&st.status==='reauth')return`<button class="lg warn" data-cfix="${esc(k)}" title="${esc((st.error||'Sign in again')+' – click to sign in')}"><i style="background:${esc(c)}"></i>${nm} \u26A0</button>`;
    const tip=k==='local'?'Local calendar (this computer only)':esc(A[k].e)+(st&&st.status==='error'?' \u2013 '+esc(st.error):'')+(st&&st.last_ok?' \u2013 synced '+new Date(st.last_ok*1e3).toLocaleString():'');
    return`<button class="lg${off?' off':''}" data-cl="${esc(k)}" title="${tip} (click to ${off?'show':'hide'})"><i style="background:${esc(c)}"></i>${nm}</button>`}).join('');
  // "Snoozed" / "Done" tag from the engine's reminder state (same key as the engine builds)
  const dayNum=d=>Math.round(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/864e5);
  const rkey=o=>o.cal==='local'?`l|${o.id}|${dayNum(o.s)}`:`r|${o.cal}|${o.id}|${o.raw.all_day?o.raw.sdate:o.raw.s}`;
  const rtag=o=>{
    if(o.hol)return'';
    const st=(CAL.rs||{})[rkey(o)],dd=dayNum(o.s)-dayNum(today);
    let t='';
    if(st)t=st.state==='done'?'<span class="rs done" title="You marked the reminder done">Done</span>':`<span class="rs snz" title="Snoozed until ${esc(clock(new Date(st.until*1e3)))}">Snoozed</span>`;
    // One Done button right here (the reminder of the day before is "a", the one of the day itself is "b").
    // Pressed again on a done event it takes the Done back and the reminders return.
    if((dd===0||dd===1)&&!(o.e<now&&!o.all)){
      const k=esc(rkey(o)+(dd===0?'#b':'#a')),dn=st&&st.state==='done';
      t=(st&&!dn?t:'')+(dn?`<span class="ra on" role="button" tabindex="0" data-ra="undone" data-rk="${k}" title="Done. Click to take it back: the reminders will come again">Done</span>`:`<span class="ra" role="button" tabindex="0" data-ra="done" data-rk="${k}" title="Stop the reminders for this event">Done?</span>`);
    }
    return t};
  const row=o=>{const i=CAL.vis.push(o)-1;
    const act=!(o.e<now&&!o.all)&&+o.s<+addD(today,1)&&Math.max(+o.e,+o.s+1)>+today;
    return`<button class="ev${o.e<now&&!o.all?' past':''}${act?' act':''}${o.hol?' hol':''}" data-ce="${i}" style="--pc:${esc(calCol(o.cal))}"><span class="tm">${o.all?'All day':esc(clock(o.s))}</span><span class="tt">${esc(o.title)}${o.loc?`<small>${esc(o.loc)}</small>`:''}</span><span class="who">${rtag(o)}${esc(calName(o.cal))}</span></button>`};
  const dl=d=>{const n=Math.round((d-today)/864e5);return n===0?'Today':n===1?'Tomorrow':d.toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'long'})};
  let up='';
  if(CAL.sel){
    const d=ldate(CAL.sel),os=calOn(occ,d);
    up=`<div class="uh"><b>${esc(d.toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'long',year:'numeric'}))}</b><button class="lnk" data-cn="up">Show upcoming</button><button class="lnk" data-cnew="${CAL.sel}">+ Add here</button></div>`+(os.map(row).join('')||'<div class="empty sm">Nothing planned</div>');
  }else{
    let n=0;up='<div class="uh"><b>Upcoming</b></div>';
    for(let i=0;i<=31;i++){const d=addD(today,i),os=calOn(occ,d).filter(o=>o.all||+o.e>=+now||+o.s>=+d&&i>0);if(!os.length)continue;n+=os.length;up+=`<div class="dh">${esc(dl(d))}</div>`+os.map(row).join('')}
    if(!n)up+='<div class="empty sm">Nothing planned in the next month</div>';
  }
  const err=CAL.err?'<div class="imgbar">The calendar engine is not reachable.</div>':'';
  const sc=rd.scrollTop;
  rd.innerHTML=`<div class="cv">${err}<div class="cvh${S.f==='rss'?' hasc':''}"><span class="cvhl"><span class="rfg" role="group" aria-label="Refresh"><button class="all" data-cn="rall" title="Refresh email, calendars and RSS feeds">\u21BB All</button><button data-cn="rmail" title="Check for new email">\u21BB Email</button><button data-cn="sync" title="Refresh the account calendars">\u21BB Calendar</button><button data-cn="rrss" title="Fetch the RSS feeds now">\u21BB RSS</button></span></span>${S.f==='rss'?`<span class="cvhc"><button class="lgt${FH?' off':''}" data-cn="feeds" title="${FH?'Show':'Hide'} the RSS feed list" aria-pressed="${!FH}">\u2630 Feeds</button></span>`:''}<span class="cvhm"><button data-cn="0">Today</button><button class="nav" data-cn="-1" title="Previous month">\u2039</button><b>${esc(new Date(CAL.y,CAL.m,1).toLocaleDateString(undefined,{month:'long',year:'numeric'}))}</b><button class="nav" data-cn="1" title="Next month">\u203A</button></span></div><div class="cvg">${wd}${cells}</div><div class="cvf"><button class="lgt${legOn()?'':' off'}" data-cn="leg" title="${legOn()?'Hide':'Show'} the calendar legend" aria-pressed="${legOn()}">\u25D0 Legend</button><div class="cvl">${legOn()?lg:''}</div><button class="snd" data-cnew="">+ Event</button></div><div class="cvu">${up}</div></div>`;
  rd.scrollTop=sc;
  // today's / running events: a moving rainbow border for a few seconds the first time they are shown, then white
  if(!calView.rb&&rd.querySelector('.cvu .ev.act')){calView.rb=1;document.body.classList.add('rbon');setTimeout(()=>document.body.classList.remove('rbon'),9000)}
}
$('#read').addEventListener('click',async e=>{
  const r=e.target.closest('[data-ra]');if(!r)return;
  e.stopImmediatePropagation();e.preventDefault();
  try{
    const a=await rpc('calendar_ack',{key:r.dataset.rk,action:r.dataset.ra,create:true});
    if(a&&a.ok)toast(r.dataset.ra==='done'?'Reminder marked done':'Done taken back \u2014 the reminders will come again');
    else toast('Could not save that: '+((a&&a.error)||'no answer from the mail engine'));
  }catch(x){toast('Could not save that: '+(x&&x.message||x))}
  calLoad();
});
$('#read').addEventListener('click',e=>{
  const b=e.target.closest('[data-cn],[data-cd],[data-ce],[data-cl],[data-cfix],[data-cnew]');if(!b||!$('#read .cv'))return;
  if(b.dataset.cn!==undefined){
    const v=b.dataset.cn;
    if(v==='up'){CAL.sel=null}
    else if(v==='rall'){
      rpc('sync_now',{}).catch(()=>{});rpc('calendar_sync',{}).catch(()=>{});
      rssAccs().forEach(rid=>rpc('rss_refresh',{account_id:rid}).catch(()=>{}));
      toast('Refreshing email, calendars and feeds\u2026');
      setTimeout(()=>{if(realMode){loadMessages();loadFeeds()}calLoad()},4000);return}
    else if(v==='rmail'){rpc('sync_now',{}).catch(()=>{});toast('Checking for new email\u2026');setTimeout(()=>{if(realMode)loadMessages()},4000);return}
    else if(v==='rrss'){const ids=rssAccs();if(!ids.length){toast('There are no feeds yet.');return}Promise.all(ids.map(id=>rpc('rss_refresh',{account_id:id}))).then(rs=>rs.every(r=>r&&r.ok)?{ok:true}:(rs.find(r=>!(r&&r.ok))||{})).then(r=>toast(r&&r.ok?'Fetching your feeds\u2026':((r&&r.error)||'Could not refresh the feeds.'))).catch(()=>toast('The mail engine is not reachable.'));setTimeout(()=>{if(realMode)loadFeeds()},4000);return}
    else if(v==='leg'){lw('ec.callegend',legOn()?0:1)}
    else if(v==='feeds'){FH=!FH;lw('ec.feedsHide',FH?1:0);$('#main').classList.toggle('nofeeds',S.f==='rss'&&FH)}
    else if(v==='sync'){rpc('calendar_sync',{}).catch(()=>{});toast('Refreshing the account calendars\u2026');setTimeout(calLoad,4000);return}
    else if(v==='0'){const n=new Date();CAL.y=n.getFullYear();CAL.m=n.getMonth();CAL.sel=null}
    else{const d=new Date(CAL.y,CAL.m+(+v),1);CAL.y=d.getFullYear();CAL.m=d.getMonth();CAL.sel=null}
    calView();
  }else if(b.dataset.cd){const k=b.dataset.cd,d=ldate(k);CAL.sel=CAL.sel===k?null:k;if(d.getMonth()!==CAL.m){CAL.y=d.getFullYear();CAL.m=d.getMonth()}calView()}
  else if(b.dataset.ce!==undefined){const o=CAL.vis[+b.dataset.ce];if(o&&!o.hol)calOpen(o)}
  else if(b.dataset.cl){const h=calHide(),k=b.dataset.cl;h.has(k)?h.delete(k):h.add(k);lw('ec.calhide',[...h]);calView()}
  else if(b.dataset.cfix){const k=b.dataset.cfix;toast('Sign in again to allow calendar access\u2026');signIn(A[k].p,A[k].e,true)}
  else if(b.dataset.cnew!==undefined)calOpen(null,b.dataset.cnew||CAL.sel||ymd(new Date()));
});
// ---- event window ----
// Reminders start at 11:30 pm the day before and repeat every 30 minutes until marked Done (Snooze = 1 hour).
const EVR=[[-2,'Remind me (from 11:30 pm the day before)'],[-1,'No reminder']];
$('#evrm').innerHTML=EVR.map(([v,t])=>`<option value="${v}">${t}</option>`).join('');
let EV=null;
function evSync(){const lock=!!(EV&&EV.rem);if(lock){$('#evrp').value='none';$('#evrp').disabled=true}else if(EV&&!EV.ro)$('#evrp').disabled=false;
  if(EV&&(EV.nw||EV.rem)){const t=EV.rem&&EV.rem.series?'Part of a repeating event: changes apply to this occurrence only. Deleting lets you choose.':'';$('#evro').textContent=t;$('#evro').style.display=t?'block':'none'}
  const all=$('#eva').checked,rep=$('#evrp').value!=='none';$('#evstw').style.visibility=all?'hidden':'visible';$('#evetw').style.visibility=all?'hidden':'visible';$('#evuw').style.visibility=rep?'visible':'hidden'}
function calOpen(o,date){
  const loc=o&&o.cal==='local'?o.raw:null,rem=o&&!loc&&!CAL.dev&&o.raw&&o.raw.uid&&A[o.cal]&&['gmail','outlook'].includes(A[o.cal].p)?{account:o.cal,uid:o.raw.uid,series:!!o.raw.series}:null,ro=!!o&&!loc&&!rem,f=id=>$('#'+id);
  EV={id:loc?loc.id:null,ro,nw:!o,rem};
  const t=new Date(),h=Math.min(t.getHours()+1,22);
  let v={title:'',all_day:false,sdate:date||ymd(t),stime:p2(h)+':00',edate:date||ymd(t),etime:p2(h+1)+':00',repeat:'none',until:'',remind:-2,location:'',notes:''};
  if(loc)v={...v,...loc};
  else if(o){const e=o.all?addD(o.e,-1):o.e;v={...v,title:o.title,all_day:o.all,sdate:ymd(o.s),stime:o.all?'09:00':h24(o.s),edate:ymd(e),etime:o.all?'10:00':h24(e),remind:o.rem,location:o.loc}}
  f('evh').textContent=ro?'Event':(loc||rem)?'Edit event':'New event';
  f('evt').value=v.title;f('eva').checked=!!v.all_day;f('evsd').value=v.sdate;f('evst').value=v.stime||'09:00';f('eved').value=v.edate||v.sdate;f('evet').value=v.etime||'10:00';
  f('evrp').value=v.repeat||'none';f('evu').value=v.until||'';f('evrm').value=String(EVR.some(x=>x[0]===v.remind)?v.remind:-2);f('evl').value=v.location||'';f('evn').value=v.notes||'';
  f('evro').textContent=ro?'From '+calName(o.cal)+' \u00B7 '+A[o.cal].e+' \u2013 read only. Change it in the account\u2019s own calendar.':loc&&loc.repeat!=='none'?'This event repeats. Changes apply to every occurrence.':'';
  f('evro').style.display=ro||(loc&&loc.repeat!=='none')?'block':'none';
  document.querySelectorAll('#ev .evf input,#ev .evf select,#ev .evf textarea').forEach(x=>x.disabled=ro);
  f('evsave').style.display=ro?'none':'';f('evdel').style.display=(loc||rem)?'':'none';f('evdel').textContent='Delete';f('evdel').dataset.sure='';
  f('evcancel').textContent=ro?'Close':'Cancel';
  const cs=['local',...keys().filter(k=>['gmail','outlook'].includes(A[k].p)&&!(CAL.acc[k]&&CAL.acc[k].status==='unsupported'))];
  f('evcal').innerHTML=cs.map(k=>`<option value="${esc(k)}">${esc(calName(k))}${k==='local'?' (this computer only)':' \u00B7 '+esc(A[k].e)}</option>`).join('');
  const lc=ls('ec.calLast','local');f('evcal').value=cs.includes(lc)?lc:'local';
  f('evcw').style.display=EV.nw?'':'none';
  evSync();calNotes();$('#ev').classList.add('show');f('evt').focus();
}
// The notes of an account's event are not kept locally: load them when the event is opened.
async function calNotes(){
  const R=EV&&EV.rem;if(!R)return;const n=$('#evn'),me=EV,bad='Notes could not be loaded, so they stay unchanged.';
  n.disabled=true;n.placeholder='Loading notes\u2026';
  try{const r=await rpc('calendar_get_remote',{account_id:R.account,uid:R.uid});
    if(EV!==me)return;
    if(r&&r.ok&&r.result&&typeof r.result.notes==='string'){n.value=r.result.notes;me.notes0=r.result.notes.trim();n.disabled=false;n.placeholder='';if(r.result.series&&!R.series){R.series=true;evSync()}}
    else n.placeholder=bad}
  catch(e){if(EV===me)n.placeholder=bad}
}
function calFail(m,acc){
  if(m&&m.startsWith('reauth: ')){const t=m.slice(8);if(confirm(t[0].toUpperCase()+t.slice(1)+'. Sign in now?'))signIn(A[acc].p,A[acc].e,true)}
  else toast(m||'Something went wrong.');
}
const calClose=()=>{$('#ev').classList.remove('show');EV=null};
async function calSave(){
  if(!EV||EV.ro)return;const f=id=>$('#'+id),all=f('eva').checked;
  const ev={title:f('evt').value.trim(),all_day:all,sdate:f('evsd').value,stime:all?'':f('evst').value,edate:f('eved').value||f('evsd').value,etime:all?'':f('evet').value,
    repeat:f('evrp').value,until:f('evrp').value==='none'?'':f('evu').value,remind:+f('evrm').value,location:f('evl').value.trim(),notes:f('evn').value.trim()};
  if(!ev.sdate){toast('Choose a start date.');return}
  if(!all&&!ev.stime){toast('Choose a start time.');return}
  if(ev.edate<ev.sdate||(!all&&ev.edate===ev.sdate&&ev.etime<ev.stime)){ev.edate=ev.sdate;ev.etime=ev.stime}
  if(EV.id)ev.id=EV.id;
  if(EV.rem){ // changing an event of a Google / Outlook calendar
    const R=EV.rem,acc=R.account;ev.repeat='none';ev.until='';
    if(!all){ev.s_ts=Math.floor(new Date(ev.sdate+'T'+ev.stime).getTime()/1e3);ev.e_ts=Math.floor(new Date(ev.edate+'T'+ev.etime).getTime()/1e3)}
    const nc=EV.notes0!==undefined&&ev.notes!==EV.notes0;
    try{const r=await rpc('calendar_update_remote',{account_id:acc,uid:R.uid,event:ev,notes_changed:nc});
      if(r&&r.ok&&r.result&&r.result.dev){toast('Changing Google/Outlook events only works inside the browser.');return}
      if(!r||!r.ok){calFail((r&&r.error)||'Could not change the event.',acc);return}
    }catch(e){toast('The mail engine is not reachable.');return}
    calClose();CAL.sig='';await calLoad();toast('Saved to '+calName(acc));return;
  }
  const ck=EV.nw?f('evcal').value:'local';
  if(ck!=='local'){ // a new event in a Google / Outlook calendar (it may repeat: the provider makes the series)
    ev.tzid=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
    if(!all){ev.s_ts=Math.floor(new Date(ev.sdate+'T'+ev.stime).getTime()/1e3);ev.e_ts=Math.floor(new Date(ev.edate+'T'+ev.etime).getTime()/1e3)}
    try{
      const r=await rpc('calendar_create',{account_id:ck,event:ev});
      if(r&&r.ok&&r.result&&r.result.dev){toast('Adding to Google/Outlook only works inside the browser.');return}
      if(!r||!r.ok){const m=(r&&r.error)||'Could not add the event.';
        if(m.startsWith('reauth: ')){if(confirm(m.slice(8)[0].toUpperCase()+m.slice(9)+'. Sign in now?'))signIn(A[ck].p,A[ck].e,true)}
        else toast(m);return}
    }catch(e){toast('The mail engine is not reachable.');return}
    lw('ec.calLast',ck);calClose();CAL.sig='';await calLoad();toast('Added to '+calName(ck));return;
  }
  try{
    const r=await rpc('calendar_save',{event:ev});
    if(r&&r.ok&&r.result&&r.result.dev){ // outside the browser: keep it in this page's storage
      const L=ls('ec.calLocal',[]);if(!ev.id)ev.id='d'+Date.now();const i=L.findIndex(x=>x.id===ev.id);if(i<0)L.push(ev);else L[i]=ev;lw('ec.calLocal',L);
    }else if(!r||!r.ok){toast((r&&r.error)||'Could not save the event.');return}
  }catch(e){toast('The mail engine is not reachable.');return}
  if(EV&&EV.nw)lw('ec.calLast','local');calClose();CAL.sig='';await calLoad();
}
async function calDelete(){
  const b=$('#evdel');if(!EV||(!EV.id&&!EV.rem))return;
  if(EV.rem&&EV.rem.series){const x=$('#evro');x.innerHTML='<div class="evdl"><span>Delete:</span><button id="evd1" type="button">This event only</button><button id="evdall" class="danger" type="button">The whole series</button><button id="evdno" type="button">Cancel</button></div>';x.style.display='block';return}
  if(b.dataset.sure!=='1'){b.dataset.sure='1';b.textContent='Click again to delete';return}
  if(EV.rem){await calDelRemote(false);return}
  try{const r=await rpc('calendar_delete',{id:EV.id});
    if(r&&r.ok&&r.result&&r.result.dev)lw('ec.calLocal',ls('ec.calLocal',[]).filter(x=>x.id!==EV.id));
    else if(!r||!r.ok){toast((r&&r.error)||'Could not delete the event.');return}
  }catch(e){toast('The mail engine is not reachable.');return}
  calClose();CAL.sig='';await calLoad();
}
async function calDelRemote(series){
  const R=EV&&EV.rem;if(!R)return;
  try{const r=await rpc('calendar_delete_remote',{account_id:R.account,uid:R.uid,series});
    if(r&&r.ok&&r.result&&r.result.dev){toast('Deleting Google/Outlook events only works inside the browser.');return}
    if(!r||!r.ok){calFail((r&&r.error)||'Could not delete the event.',R.account);return}
  }catch(e){toast('The mail engine is not reachable.');return}
  calClose();CAL.sig='';await calLoad();toast(series?'Deleted the whole series.':'Deleted.');
}
$('#evro').addEventListener('click',e=>{const id=e.target.id;if(id==='evd1')calDelRemote(false);else if(id==='evdall')calDelRemote(true);else if(id==='evdno')evSync()});
$('#evsave').onclick=calSave;$('#evdel').onclick=calDelete;$('#evcancel').onclick=calClose;$('#evx').onclick=calClose;
$('#ev').addEventListener('click',e=>{if(e.target.id==='ev')calClose()});
$('#eva').onchange=evSync;$('#evrp').onchange=evSync;$('#evcal').onchange=evSync;
$('#evsd').onchange=e=>{if($('#eved').value<e.target.value)$('#eved').value=e.target.value};
$('#evst').onchange=e=>{if($('#eved').value===$('#evsd').value&&$('#evet').value<=e.target.value){const[h,m]=e.target.value.split(':').map(Number);$('#evet').value=h>=23?'23:59':p2(h+1)+':'+p2(m)}};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&EV)calClose();if(e.key==='Enter'&&EV&&!EV.ro&&e.target.tagName==='INPUT'&&e.target.type!=='checkbox'){e.preventDefault();calSave()}});
// ---- reminders: the engine decides when they are due (it also works while this page is closed) ----
function calSetUi(){document.querySelectorAll('[data-cnotif]').forEach(b=>b.classList.toggle('on',(b.dataset.cnotif==='1')===!!S.cnotif));}
$('#menu').addEventListener('click',e=>{const b=e.target.closest('[data-cnotif]');if(!b)return;
  S.cnotif=+b.dataset.cnotif;rpc('set_settings',{calendar_notifications:!!S.cnotif}).catch(()=>toast('Could not save the setting.'));
  calSetUi()});
// The engine has no time zone database: it is told the zone (minutes east of UTC).
const calTz=()=>rpc('set_settings',{tz:-new Date().getTimezoneOffset()}).catch(()=>{});
calTz();setInterval(calTz,6e5);document.addEventListener('visibilitychange',()=>{if(!document.hidden)calTz()});
setInterval(()=>{if(calShown()&&!document.hidden&&!$('#ev').classList.contains('show'))calLoad()},8000);
setInterval(()=>{if(calShown()&&!$('#ev').classList.contains('show'))calView()},6e4);
calSetUi();
$('#menu').addEventListener('click',e=>{const b=e.target.closest('[data-hol]');if(!b)return;HOL.on=b.dataset.hol==='1';lw('ec.hol',HOL.on?1:0);holSetUi();holLoad().then(()=>{if(calShown())calView()})});
$('#hcc').addEventListener('change',e=>{const v=e.target.value.trim().toUpperCase();HOL.cc=/^[A-Z]{2}$/.test(v)?v:'';lw('ec.holcc',HOL.cc);holSetUi();holLoad().then(()=>{if(calShown())calView()})});
holSetUi();holLoad();setInterval(holLoad,6*36e5);

// ---- first run: no wallpaper, no mail UI, only a starfield flying toward you behind the welcome and sign-in cards ----
let FR=!ls('ec.welcome',0)&&!ls('ec.intro',0),FX=null; // the space intro + slide-in are for the very first start only
function frStars(){
  // Same star field as the welcome page: warm/blue streaks, slow drift, a warp at the start that eases back down.
  // The returned function starts the fade-out; the stars keep flying (and speed up a little) while it fades.
  const c=document.createElement('canvas');c.id='fx';document.body.appendChild(c);
  const ctx=c.getContext('2d'),BASE=0.0015,PEAK=0.05,COUNT=520,st=[];
  const reduce=matchMedia('(prefers-reduced-motion:reduce)').matches;
  let W=0,H=0,raf=0,run=true,endT=0,cur=BASE;
  const sm=x=>{x=Math.min(1,Math.max(0,x));return x*x*(3-2*x)};
  const fit=()=>{const d=devicePixelRatio||1;W=innerWidth;H=innerHeight;c.width=W*d;c.height=H*d;ctx.setTransform(d,0,0,d,0,0)};
  const reset=(s,any)=>{s.x=Math.random()*2-1;s.y=Math.random()*2-1;s.z=any?Math.random():1;
    s.hue=Math.random()<.2?210+Math.random()*60:40+Math.random()*20;s.sat=Math.random()<.2?80:20;return s};
  for(let i=0;i<COUNT;i++)st.push(reset({},true));
  fit();addEventListener('resize',fit);
  const t0=performance.now();
  const frame=now=>{
    if(!run)return;
    const t=(now-t0)/1000;
    let target=BASE+(reduce?0:PEAK*(t<3.2?Math.pow(sm(t/3.2),2):Math.exp(-(t-3.2)/1.1)));
    if(endT){const u=Math.min(1,(now-endT)/2600);target=Math.max(target,BASE+0.04*u*u)} // a little faster while the cards slide in
    cur+=(target-cur)*.08;
    const speed=cur,cx=W/2,cy=H/2,half=Math.max(W,H)*.25;
    ctx.clearRect(0,0,W,H);
    for(const s of st){
      const pz=s.z+speed*3.2;s.z-=speed;
      if(s.z<=.02){reset(s,false);continue}
      const x2=cx+s.x/s.z*half,y2=cy+s.y/s.z*half,x1=cx+s.x/pz*half,y1=cy+s.y/pz*half;
      if(x2<-50||x2>W+50||y2<-50||y2>H+50){reset(s,false);continue}
      ctx.strokeStyle='hsla('+s.hue+','+s.sat+'%,92%,'+Math.min(1,(1-s.z)*1.6+.1)+')';
      ctx.lineWidth=Math.max(.6,(1-s.z)*2.2);ctx.lineCap='round';
      ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke()
    }
    raf=requestAnimationFrame(frame)
  };
  raf=requestAnimationFrame(frame);
  return()=>{endT=performance.now();c.classList.add('out');
    setTimeout(()=>{run=false;cancelAnimationFrame(raf);removeEventListener('resize',fit);c.remove()},3200)}
}
function endFirstRun(){
  if(!FR)return;FR=false;
  const b=document.body;
  b.classList.remove('fr');b.classList.add('frin','frbg');setTimeout(()=>b.classList.remove('frbg'),3400); // stars fade while the bars slide in: top bar from above, mail list from the left, calendar/reading pane from the right
  setTimeout(()=>b.classList.remove('frin'),2100);
  if(FX){FX();FX=null}
  setTimeout(bgset,1500); // the wallpaper comes after the slide
}
if(FR){lw('ec.intro',1);document.body.classList.add('fr');FX=frStars()}
loadSettings();all();mk();theme();bgset();imgset();notifset();loadNotif();

// Wiring check: asks the engine for its version (the page still runs on sample data).
rpc('ping').then((r) => console.log('mail engine:', r)).catch(() => console.log('mail engine not reachable'));

// ---- real accounts (sign-in through the engine) ----
const PROV={gmail:{n:'Gmail',c:'#ea4335',l:'G'},outlook:{n:'Outlook',c:'#0078d4',l:'O'}};
function toast(t){
  let d=$('#toast');
  if(!d){d=document.createElement('div');d.id='toast';d.setAttribute('role','status');d.setAttribute('aria-live','polite');d.title='Click to dismiss';d.addEventListener('click',()=>d.classList.remove('show'));document.body.appendChild(d)}
  t=String(t);d.textContent=t;
  clearTimeout(d._t);d.classList.remove('show');void d.offsetWidth; // start from the hidden spot so it slides down every time
  d.classList.add('show');
  d._t=setTimeout(()=>d.classList.remove('show'),Math.min(14000,4500+t.length*45)); // slides back up
}
// ---- RSS: a plain list of feeds (no accounts). The engine keeps one hidden RSS account that owns them; items are read like mail ----
// Each feed has its own refresh time: the default (Settings, 15 minutes at first) or a number of minutes of its own.
// A feed can also be "limited": every fetch then takes in only a few of the newest new items (the number is its own, set per feed).
const evText=(e,n)=>(e>0?`Fetched every ${e} min.`:`Fetched every ${RSSCFG.mins} min (the default, change it in Settings).`)+(n>0?` Takes at most ${n} new item${n===1?'':'s'} per fetch.`:'');
const clampN=(v,mx)=>Math.min(mx,Math.max(0,Math.round(+v)||0));
const rssColor=()=>RSSCOL||(rssAcc()?prof(rssAcc()).color:'#f26522');
// "Default refresh" and "Limited" are check boxes; the minutes / items boxes under them only work when it makes sense
function fmUi(){
  const d=$('#fdef');if(!d)return;
  const en=$('#fevn'),il=$('#fliv');
  d.checked=!FEV;en.disabled=!FEV;if(document.activeElement!==en)en.value=FEV||RSSCFG.mins;
  $('#flim').checked=FLIMN>0;il.disabled=!FLIMN;if(document.activeElement!==il)il.value=FLIMN||'';
  $('#fmh').textContent=evText(FEV,FLIMN);
}
const fSave=()=>{lw('ec.feedev',FEV);lw('ec.feedlim',FLIMN)};
$('#fdef').addEventListener('change',e=>{FEV=e.target.checked?0:FEVL;fSave();fmUi();if(FEV){$('#fevn').focus();$('#fevn').select()}});
$('#fevn').addEventListener('change',e=>{const v=clampN(e.target.value,1440);if(v){FEV=FEVL=v}fSave();fmUi()});
$('#flim').addEventListener('change',e=>{FLIMN=e.target.checked?FLIML:0;fSave();fmUi();if(FLIMN){$('#fliv').focus();$('#fliv').select()}});
$('#fliv').addEventListener('change',e=>{const v=clampN(e.target.value,100);if(v){FLIMN=FLIML=v}fSave();fmUi()});
function rcolUi(){const b=$('#fcolor');if(b)b.style.setProperty('--pc',rssColor())}
function rcfgUi(){const a=$('#rsm');if(a&&document.activeElement!==a)a.value=RSSCFG.mins}
function rcfgSave(){
  const m=clampN($('#rsm').value,1440)||RSSCFG.mins;
  RSSCFG={mins:m};rcfgUi();fmUi();
  rpc('set_settings',{rss_default_mins:m}).catch(()=>toast('Could not save the setting.'));
}
$('#rsm').addEventListener('change',rcfgSave);
async function loadFeeds(){
  if(!rssAccs().length||!realMode){FEEDS=[];if(S.f==='rss')feedsView();return}
  try{const r=await rpc('rss_feeds',{});if(r.ok&&Array.isArray(r.result)){FEEDS=r.result;if(S.f==='rss')feedsView()}}catch(e){}
}
function feedsView(){
  const el=$('#fls');if(!el)return;
  const un=u=>M.filter(m=>m.f==='rss'&&m.u&&(!u||m.fa===u)).length,tot=un('');
  const row=f=>{const n=un(f.url),on=S.feed===f.url,bd=(f.every>0?`<span class="fb">${f.every} min</span>`:'')+(f.limit>0?`<span class="fb">limit ${f.limit}</span>`:'');
    return `<div class="fdw"><button class="fd${on?' on':''}" data-feed="${esc(f.url)}" title="${esc(f.error?(f.title||f.url)+' \u2013 '+f.error:f.url)}"><span class="ft">${f.error?'\u26A0 ':''}${esc(f.title||f.url)}</span>${bd}${n?`<span class="n">${n}</span>`:''}</button><button class="fx" data-fedit="${f.id}" title="Refresh time and limit of this feed">\u2699</button><button class="fx" data-fdel="${f.id}" title="Remove this feed">\u2715</button></div>`};
  let h=`<button class="fd all${S.feed?'':' on'}" data-feed="">All feeds${tot?`<span class="n">${tot}</span>`:''}</button>`+FEEDS.map(row).join('');
  if(!FEEDS.length)h+='<div class="empty sm">No feeds yet. Type a feed or website address below and press Add.</div>';
  if(el._h!==h){el._h=h;el.innerHTML=h}
  fmUi();rcolUi();
}
async function addFeed(){
  const inp=$('#furl'),btn=$('#fadd'),url=inp.value.trim();if(!url)return;
  inp.disabled=btn.disabled=true;btn.textContent='Adding\u2026';
  try{const r=await rpc('rss_add',{url,every:FEV,limit:FLIMN});
    if(r&&r.ok&&r.result&&!r.result.dev){
      inp.value='';toast('Added '+(r.result.title||r.result.url));
      if(!rssAccs().length)await refreshAccounts(); // the hidden RSS account exists from now on
      await loadFeeds();await loadMessages()}
    else if(r&&r.ok)toast('Adding feeds only works inside the browser.');
    else toast((r&&r.error)||'Could not add that feed.')}
  catch(e){toast('The mail engine is not reachable.')}
  inp.disabled=btn.disabled=false;btn.textContent='Add';inp.focus();
}
function feedsToggle(){FH=!FH;lw('ec.feedsHide',FH?1:0);$('#main').classList.toggle('nofeeds',S.f==='rss'&&FH);if($('#read .cv'))calView()}
// colour of the RSS strip: its own button in the feed list header
function setRssColor(c){RSSCOL=c||null;lw('ec.rsscol',RSSCOL);bars();list();rcolUi()}
function rcolMenu(btn){
  document.getElementById('rcm')?.remove();
  const m=document.createElement('div');m.id='rcm';m.className='menu show rcm';
  const r=btn.getBoundingClientRect();
  m.style.cssText=`position:fixed;top:${r.bottom+6}px;right:${Math.max(8,innerWidth-r.right)}px;left:auto;display:block;z-index:40`;
  const cur=rssColor().toLowerCase(),custom=!!RSSCOL&&!SW.some(c=>c.toLowerCase()===cur);
  m.innerHTML='<h4>Colour of the RSS strip</h4><div class="rsw">'+SW.map((c,i)=>(i===11?`<label class="cs${custom?' set':''}" title="Custom colour"${custom?` style="background:${esc(cur)}"`:''}><input type="color" id="rcu" value="${/^#[0-9a-f]{6}$/i.test(cur)?cur:'#f26522'}"></label>`:'')+`<button data-rc="${c}" style="background:${c}" title="${c}"${c.toLowerCase()===cur?' class="on"':''}></button>`).join('')+'</div><button class="rcr" data-rc="">Default colour</button>';
  document.body.appendChild(m);
  m.addEventListener('click',e=>{const b=e.target.closest('[data-rc]');if(!b)return;setRssColor(b.dataset.rc||null);m.remove();document.removeEventListener('click',off,true)});
  m.querySelector('#rcu').addEventListener('input',e=>{setRssColor(e.target.value);const l=e.target.parentNode;l.style.background=e.target.value;l.classList.add('set');m.querySelectorAll('.rsw button.on').forEach(x=>x.classList.remove('on'))});
  const off=ev=>{if(m.contains(ev.target))return;m.remove();document.removeEventListener('click',off,true)};
  setTimeout(()=>document.addEventListener('click',off,true),0);
}
function feedEdit(btn,f){
  document.getElementById('fem')?.remove();
  const m=document.createElement('div');m.id='fem';m.className='menu show fem';
  const r=btn.getBoundingClientRect();
  m.style.cssText=`position:fixed;top:${r.bottom+6}px;right:${Math.max(8,innerWidth-r.right)}px;left:auto;display:block;z-index:40`;
  m.innerHTML=`<h4>${esc(f.title||f.url)}</h4><div class="fopt"><label class="chk"><input type="checkbox" data-e="def"> Default refresh</label><label class="chk"><input type="checkbox" data-e="lim"> Limited</label><label class="fnum"><input data-e="n" type="number" min="1" max="1440" step="1"> min</label><label class="fnum"><input data-e="i" type="number" min="1" max="100" step="1" placeholder="items"> items</label></div><button class="snd" data-e="save">Save</button>`;
  const q=k=>m.querySelector('[data-e="'+k+'"]'),def=q('def'),lim=q('lim'),n=q('n'),it=q('i');
  let last={n:f.every>0?f.every:30,i:f.limit>0?f.limit:10};
  const ui=()=>{n.disabled=def.checked;it.disabled=!lim.checked;n.value=def.checked?RSSCFG.mins:last.n;it.value=lim.checked?last.i:''};
  def.checked=!(f.every>0);lim.checked=f.limit>0;ui();
  def.onchange=()=>{ui();if(!def.checked){n.focus();n.select()}};lim.onchange=()=>{ui();if(lim.checked){it.focus();it.select()}};
  n.onchange=()=>{const v=clampN(n.value,1440);if(v)last.n=v;ui()};it.onchange=()=>{const v=clampN(it.value,100);if(v)last.i=v;ui()};
  q('save').onclick=async()=>{
    const every=def.checked?0:clampN(n.value,1440),limit=lim.checked?clampN(it.value,100):0;
    if(!def.checked&&!every){toast('Enter the minutes between refreshes (1 to 1440).');return}
    if(lim.checked&&!limit){toast('Enter how many new items to take per fetch (1 to 100).');return}
    try{const x=await rpc('rss_set_feed',{feed_id:f.id,every,limit});if(!x||!x.ok){toast((x&&x.error)||'Could not save the feed.');return}}catch(e){toast('The mail engine is not reachable.');return}
    m.remove();document.removeEventListener('click',off,true);await loadFeeds();toast('Saved '+(f.title||f.url));
  };
  document.body.appendChild(m);
  const off=ev=>{if(m.contains(ev.target))return;m.remove();document.removeEventListener('click',off,true)};
  setTimeout(()=>document.addEventListener('click',off,true),0);
}
$('#feeds').addEventListener('click',async e=>{
  const fd=e.target.closest('[data-feed]'),fx=e.target.closest('[data-fdel]'),fm=e.target.closest('[data-fedit]');
  if(e.target.closest('#fhide')){feedsToggle();return}
  if(e.target.closest('#fcolor')){e.stopPropagation();rcolMenu($('#fcolor'));return}
  if(fm){const f=FEEDS.find(x=>String(x.id)===fm.dataset.fedit);if(f){e.stopPropagation();feedEdit(fm,f)}return}
  if(fx){const f=FEEDS.find(x=>String(x.id)===fx.dataset.fdel);if(!f)return;
    if(!confirm('Remove "'+(f.title||f.url)+'" and its items from this computer?'))return;
    try{const r=await rpc('rss_remove',{feed_id:f.id});if(!r||!r.ok){toast((r&&r.error)||'Could not remove the feed.');return}}catch(x){toast('The mail engine is not reachable.');return}
    if(S.feed===f.url)S.feed=null;await loadFeeds();await loadMessages();toast('Removed '+(f.title||f.url));return}
  if(fd){S.feed=fd.dataset.feed||null;S.sel=null;all();return}
  if(e.target.closest('#frefresh')){if(!FEEDS.length){toast('There are no feeds yet.');return}try{const r=await rpc('rss_refresh',{});toast(r&&r.ok?'Fetching your feeds\u2026':((r&&r.error)||'Could not refresh.'))}catch(x){toast('The mail engine is not reachable.')}return}
  if(e.target.closest('#fadd'))addFeed();
});
$('#furl').onkeydown=e=>{if(e.key==='Enter')addFeed()};
async function refreshAccounts(){
  const r=await rpc('list_accounts');
  if(r.ok&&Array.isArray(r.result)&&!r.result.length)NOACC=true; // the engine answered: there is no account yet
  if(!r.ok||!Array.isArray(r.result)||!r.result.length)return false;
  A={};
  r.result.forEach(a=>{const p=PROV[a.provider]||(a.provider==='rss'?{n:'RSS',c:'#f26522',l:'R'}:isPw(a.provider)?{n:imName(a.email),c:'#5f6368',l:String(a.email||'?')[0].toUpperCase()}:{n:a.provider,c:'#5f6368',l:'?'});A[a.id]={n:p.n,c:p.c,l:p.l,p:a.provider,e:a.email}});
  realMode=true;M=[];setSel([]);S.sel=null;
  cfFill();
  setSel(S.sa.filter(k=>A[k]));
  all();
  await loadMessages();
  await loadFeeds();
  return true;
}
// With a fixed return address (Yahoo) nothing on this computer listens there, so after signing in the browser ends on a page
// that cannot be reached. Its address holds the sign-in code: the person pastes it here and the engine finishes the sign-in.
let PASTE=null;
function closePaste(){if(PASTE){PASTE.remove();PASTE=null}}
function showPaste(fid){
  closePaste();
  const d=document.createElement('div');d.className='pp show';d.id='pastedlg';d.setAttribute('role','dialog');d.setAttribute('aria-modal','true');d.setAttribute('aria-label','Finish the sign-in');
  d.innerHTML='<div class="pc pastec"><div class="ph"><h3>Finish the sign-in</h3><button class="px" data-x title="Close" aria-label="Close">\u2715</button></div>'
   +'<p class="pastep">Sign in in the new tab. When it ends on a page that cannot be reached (an address that starts with <b>https://localhost</b>), copy that page\u2019s address from the address bar and paste it here.</p>'
   +'<input id="pasteq" placeholder="https://localhost/?code=\u2026" autocomplete="off" spellcheck="false"><div id="pastem" class="pastem" aria-live="polite"></div>'
   +'<div class="pb"><span class="sp"></span><button data-x>Cancel</button><button class="snd" id="pasteok">Continue</button></div></div>';
  document.body.appendChild(d);PASTE=d;
  const q=d.querySelector('#pasteq'),m=d.querySelector('#pastem');
  const go=async()=>{
    const v=q.value.trim();if(!v){m.textContent='Paste the address first.';return}
    m.style.color='';m.textContent='Checking\u2026';
    let r=null;try{r=await rpc('oauth_paste',{flow_id:fid,url:v})}catch(e){}
    if(!PASTE)return;
    if(r&&r.ok)m.textContent='Signing in\u2026';
    else{m.style.color='#e5484d';m.textContent=(r&&r.error)||'The mail engine did not answer.'}
  };
  d.addEventListener('click',e=>{if(e.target.closest('[data-x]')||e.target===d){closePaste();return}if(e.target.closest('#pasteok'))go()});
  q.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();go()}if(e.key==='Escape')closePaste()});
  q.addEventListener('paste',()=>setTimeout(go,0));
  setTimeout(()=>q.focus(),50);
}
async function signIn(p,hint,cal){
  try{
    const r=await rpc('begin_oauth',{provider:p,...(hint?{login_hint:hint}:{}),...(cal&&p==='outlook'?{calendar:true}:{})});
    if(!r.ok){if(/oauth_clients\.json/.test(r.error||'')){toast('Choose how to sign in first.');openCreds(false);return}toast(r.error||'Could not start the sign-in');return}
    if(!r.result||!r.result.url){toast('Signing in needs the browser engine (chrome://emailclient)');return}
    navigate(r.result.url,true);
    toast('Finish signing in in the new tab\u2026');
    if(r.result.paste)showPaste(r.result.flow_id);
    const end=Date.now()+300000;
    while(Date.now()<end){
      await new Promise(x=>setTimeout(x,1500));
      const s=await rpc('oauth_status',{flow_id:r.result.flow_id});
      if(!s.ok){closePaste();toast(s.error);return}
      if(s.result.state==='done'){closePaste();await refreshAccounts();toast((hint?(cal?'Calendar access allowed for ':'Signed in again as '):'Added ')+s.result.email+'. Syncing your mail now\u2026');rpc('sync_now',{}).catch(()=>{});rpc('calendar_sync',{}).catch(()=>{});const nid=Object.keys(A).find(k=>String(A[k].e).toLowerCase()===String(s.result.email).toLowerCase());if(nid&&!profs()[nid])openProfile(nid);return}
      if(s.result.state==='failed'){closePaste();toast('Sign-in failed: '+s.result.error);return}
    }
    closePaste();toast('The sign-in took too long and was cancelled');
  }catch(e){toast('The mail engine is not reachable')}
}
async function removeAccount(k){
  if(!A[k])return;const email=A[k].e;
  try{
    const r=await rpc('remove_account',{id:k});
    if(!r||!r.ok){toast((r&&r.error)||'Could not remove the account.');return}
    const P={...profs()};delete P[k];PC=P;lw('ec.profiles',P);delete S.ap[k];
    lw('ec.calhide',ls('ec.calhide',[]).filter(x=>x!==k));CAL.sig='';
    if(r.result&&r.result.dev){ // demo accounts (page opened outside the browser)
      if(Object.keys(A).length<2){toast('Keep at least one demo account.');return}
      delete A[k];M=M.filter(m=>m.a!==k);M.forEach((m,i)=>{m.id=i});if(S.sa.includes(k))setSel(S.sa.filter(x=>x!==k));S.sel=null;S.pin=null;cfFill();all();
    }else if(!(await refreshAccounts())){toast('Removed '+email+'. No accounts left.');setTimeout(()=>location.reload(),900);return}
    toast('Removed '+email+' and its mail and calendar from this computer.');
  }catch(e){toast('The mail engine is not reachable')}
}
function addMenu(btn){
  document.getElementById('addm')?.remove();
  const m=document.createElement('div');m.id='addm';m.className='menu show';
  const r=btn.getBoundingClientRect();
  m.style.cssText=`position:fixed;top:${r.bottom+6}px;right:14px;left:auto;display:block;z-index:40`;
  const row=(attrs,style,ic,t)=>`<button ${attrs} style="background:color-mix(in srgb,${style} 14%,transparent)"><span class="amic">${ic}</span><span class="amt">${t}</span></button>`;
  m.innerHTML='<h4>Add account</h4>'+Object.entries(PROV).filter(([k])=>k==='gmail'||k==='outlook').map(([k,v])=>row(`data-prov="${k}"`,v.c,PI[k]?`<img class="pi" src="${PI[k]}" alt="">`:'',v.n)).join('')+row('data-imap="1"','#5f6368',IMAPIMG,'IMAP/POP3/SMTP');
  document.body.appendChild(m);
  requestAnimationFrame(()=>requestAnimationFrame(()=>m.classList.add('in')));   // slides down
  const close=()=>{if(m._c)return;m._c=1;m.classList.remove('in');setTimeout(()=>m.remove(),240)};   // slides back up
  m._close=close;
  m.onclick=e=>{const b=e.target.closest('[data-prov]');if(b){close();signIn(b.dataset.prov);return}if(e.target.closest('[data-imap]')){close();openImap()}};
  setTimeout(()=>document.addEventListener('click',close,{once:true}),0);
}
$('#ac').addEventListener('click',e=>{const b=e.target.closest('button[title="Add account"]');if(b){e.stopPropagation();const ex=document.getElementById('addm');if(ex&&!ex._c){ex._close();return}addMenu(b)}});
// ---- real mail: shown from the engine's local copy (works offline) ----
let cctx=null;
const ref=m=>({account_id:m.a,folder:m.f,uid:m.uid});
function pushRead(list,read){const refs=list.filter(m=>m.real).map(ref);if(refs.length)rpc('set_read',{refs,read}).catch(()=>toast('Could not save that change.'))}
async function openReal(m,wasUnread){
  if(!m||!m.real)return;
  if(wasUnread)pushRead([m],true);
  if(m.loaded){if(m.html&&m.remote&&true)loadImages(m,true);return}
  m.fetching=true;
  try{const r=await rpc('get_message',ref(m));if(r.ok){m.body=r.result.text;m.html=r.result.html||null;m.remote=!!r.result.has_remote_images;m.atts=r.result.attachments||[];m.loaded=true}else{m.body=r.error||'Could not load this message.';m.loaded=true}}
  catch(e){m.body='The mail engine is not reachable.'}
  m.fetching=false;if(m._wt){clearTimeout(m._wt);m._wt=0}
  if(S.sel===m.id)read();
  if(m.html&&m.remote&&true)loadImages(m,true);
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-lm]');if(!b||LMBUSY)return;
  const ids=keys().filter(k=>A[k].p!=='rss'&&selA(k)&&!NOMORE[k]);if(!ids.length)return;
  LMBUSY=true;list();
  let added=0,fail='';
  for(const id of ids){ // one account after the other
    try{
      const r=await rpc('load_more',{account_id:id});
      if(r&&r.ok&&r.result&&r.result.dev){fail='Loading more mail only works inside the browser.';break}
      if(r&&r.ok&&r.result){const n=r.result.added||0;added+=n;if(!n)NOMORE[id]=true}
      else fail=(r&&r.error)||'The mail engine did not answer.';
    }catch(x){fail='The mail engine is not reachable.'}
  }
  LMBUSY=false;
  if(added)await loadMessages();else list();
  toast(added?`Loaded ${added} older ${added===1?'email':'emails'}`:fail||'There is no older mail to load.');
});
async function loadMessages(){
  const r=await rpc('list_messages',{folder:'every',limit:5000});
  if(!r.ok||!Array.isArray(r.result))return;
  let rows=r.result;if(rssAccs().length){try{const rr=await rpc('list_messages',{folder:'rss',limit:1000});if(rr.ok&&Array.isArray(rr.result))rows=rows.concat(rr.result)}catch(e){}}
  const keep=S.sel!=null?M[S.sel]:null,wasPinned=S.pin!=null&&S.pin===S.sel,now=Date.now()/1000;
  const bodies=new Map(M.filter(m=>m.real&&m.loaded).map(m=>[m.a+'/'+m.f+'/'+m.uid,m]));
  M=rows.filter(x=>A[x.account_id]).map((x,i)=>({id:i,a:x.account_id,f:x.folder,uid:x.uid,fa:x.from_addr,link:x.message_id,to:x.to_addrs||'',ts:x.ts,from:x.from_name||x.from_addr,subj:x.subject||'(no subject)',...(()=>{const o=bodies.get(x.account_id+'/'+x.folder+'/'+x.uid);return o?{body:o.body,html:o.html,remote:o.remote,atts:o.atts,loaded:true}:{body:'',html:null,remote:false,atts:[],loaded:false}})(),age:Math.max(0,Math.round((now-x.ts)/60)),u:x.unread,real:true}));
  const i=keep?M.findIndex(m=>m.a===keep.a&&m.f===keep.f&&m.uid===keep.uid):-1;
  S.sel=i<0?null:i;S.pin=(wasPinned&&i>=0)?i:null;
  all();
}
// ---- remote images: only when asked (they tell the sender the mail was opened) ----
const IMGLD='<span class="imgld" role="status"><i></i>Loading images</span>';
// "Loading images" with a small spinner at the right end of the action row; changed in place so the mail does not redraw.
function imgInd(m,on){
  if(S.sel!==m.id)return;
  const row=document.querySelector('#read .mact');if(!row)return;
  row.querySelectorAll('.imgld,.imgre').forEach(e=>e.remove());
  if(on)row.insertAdjacentHTML('beforeend',IMGLD);
}
async function loadImages(m){
  if(m.imgBusy)return;
  m.imgBusy=true;imgInd(m,true);
  try{const f=document.querySelector('#mailframe');if(f&&S.sel===m.id)markImgs(f.contentDocument)}catch(e){}
  // One round: the engine gives up on a slow batch but keeps the pictures it has, so ask again as long as that
  // brings more. Nothing is shown while this runs.
  const round=async()=>{
    let r,im,last=-1;
    try{
      for(let n=0;n<10;n++){
        r=await rpc('get_message',{...ref(m),load_images:true,all_images:!!S.imgall});
        if(!r.ok)break;
        m.html=r.result.html||m.html;m.remote=false;
        im=r.result.images;
        if(im){m.imgLoaded=im.loaded;m.imgFound=im.found}
        if(!im||im.loaded>=im.found||im.loaded<=last)break;
        last=im.loaded;
      }
    }catch(e){return false}
    return !!(r&&r.ok)&&(!im||im.loaded>=im.found);
  };
  let done=await round();
  if(!done){await new Promise(r=>setTimeout(r,1500));done=await round()}   // once more, automatically, and that is all
  m.imgFailed=!done;m.imgBusy=false;
  if(S.sel===m.id){
    if(patchFrame(m)){   // the mail stays as it is (no redraw, scroll kept): only the pictures are swapped in
      imgInd(m,false);
      if(m.imgFailed){const row=document.querySelector('#read .mact');if(row)row.insertAdjacentHTML('beforeend','<button class="imgre" data-a="loadimg">'+(m.imgFound?m.imgLoaded+'/'+m.imgFound+' ':'')+'reload images</button>')}
    }else read();      // the mail's structure changed: draw it again
  }
}
// A picture that is still on its way shows a quiet box with a small spinner. It already has the size the mail gives it
// (width/height), so the text around it does not jump when the picture arrives.
const ECL_SPIN="<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><circle cx='16' cy='16' r='12' fill='none' stroke='#8a8f98' stroke-opacity='.35' stroke-width='3'/><path d='M16 4a12 12 0 0 1 12 12' fill='none' stroke='#4f8cff' stroke-width='3' stroke-linecap='round'><animateTransform attributeName='transform' type='rotate' from='0 16 16' to='360 16 16' dur='.9s' repeatCount='indefinite'/></path></svg>";
const ECL_CSS='img.ecl{display:inline-block;background:rgba(128,128,128,.14) url("data:image/svg+xml,'+encodeURIComponent(ECL_SPIN)+'") center/26px 26px no-repeat;border-radius:4px;color:transparent;content:url("data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==")}img.ecl:not([width]):not([height]){min-width:44px;min-height:44px}';
function markImgs(d){
  try{
    if(!d||!d.head)return;
    if(!d.getElementById('ecl-css')){const s=d.createElement('style');s.id='ecl-css';s.textContent=ECL_CSS;d.head.appendChild(s)}
    d.querySelectorAll('img').forEach(i=>{
      if(!/^https?:/i.test(i.getAttribute('src')||''))return;
      const w=parseInt(i.getAttribute('width'),10),h=parseInt(i.getAttribute('height'),10);
      if(w<=3||h<=3)return;   // tracking pixels stay invisible
      i.classList.add('ecl');
    });
  }catch(e){}
}
function clearImgs(d){try{d.querySelectorAll('img.ecl').forEach(i=>i.classList.remove('ecl'));const s=d.getElementById('ecl-css');if(s)s.remove()}catch(e){}}
// Puts the newly loaded pictures into the mail that is already on screen, without reloading it. Returns false when the
// new HTML is not the same mail apart from its pictures (then the caller redraws).
function patchFrame(m){
  try{
    const mf=document.querySelector('#mailframe'),d=mf&&mf.contentDocument;
    if(!d||!d.documentElement||!d.body||!m.html)return false;
    clearImgs(d);
    const sm=(m.sm&&m.smSrc===m.html)?m.sm:(m.sm=starMail(m.html),m.smSrc=m.html,m.sm);
    const nd=new DOMParser().parseFromString(frameDoc(sm.h),'text/html');
    const a=[...d.querySelectorAll('*')],b=[...nd.querySelectorAll('*')];
    if(a.length!==b.length||a.some((e,i)=>e.tagName!==b[i].tagName))return false;
    a.forEach((e,i)=>{
      const n=b[i];
      if(e.tagName==='STYLE'){if(e.textContent!==n.textContent)e.textContent=n.textContent;return}
      for(const at of ['src','srcset','background','poster']){
        const v=n.getAttribute(at);
        if(v!==e.getAttribute(at)){v===null?e.removeAttribute(at):e.setAttribute(at,v)}
      }
      const s=n.getAttribute('style'),o=e.getAttribute('style');
      if(s!==o&&((s||'').includes('url(')||(o||'').includes('url('))){s===null?e.removeAttribute('style'):e.setAttribute('style',s)}
    });
    return true;
  }catch(e){return false}
}
// ---- settings are kept between starts ----
function loadSettings(){try{const o=JSON.parse(localStorage.getItem('ec.settings')||'{}');for(const k of ['th','tint','tcol','bg','bgc','sort','l','img','imgall'])if(k in o)S[k]=o[k]}catch(e){}}
function saveSettings(){try{localStorage.setItem('ec.settings',JSON.stringify({th:S.th,tint:S.tint,tcol:S.tcol,bg:S.bg,bgc:S.bgc,sort:S.sort,l:S.l,img:S.img,imgall:S.imgall}))}catch(e){}}
// The notification setting lives in the engine (the browser reads it there), not in this page.
function notifset(){
  document.querySelectorAll('[data-notif]').forEach(b=>b.classList.toggle('on',(b.dataset.notif==='1')===!!S.notif));
  document.querySelectorAll('[data-rnotif]').forEach(b=>b.classList.toggle('on',(b.dataset.rnotif==='1')===!!S.rnotif));
  document.querySelectorAll('[data-badge]').forEach(b=>b.classList.toggle('on',(b.dataset.badge==='1')===!!S.badge));
}
async function loadNotif(){try{const r=await rpc('get_settings'),s=r.ok&&r.result;
  if(s){
    if(typeof s.notifications==='boolean')S.notif=s.notifications?1:0;
    if(typeof s.rss_notifications==='boolean')S.rnotif=s.rss_notifications?1:0;
    if(typeof s.badge==='boolean')S.badge=s.badge?1:0;
    if(s.account_prefs&&typeof s.account_prefs==='object')S.ap=s.account_prefs;
    if(typeof s.calendar_notifications==='boolean')S.cnotif=s.calendar_notifications?1:0;
    if(Number.isFinite(s.rss_default_mins))RSSCFG.mins=s.rss_default_mins;
    rcfgUi();fmUi();
    notifset();calSetUi();
  }}catch(e){}}
$('#menu').addEventListener('click',e=>{const b=e.target.closest('[data-notif]');if(!b)return;S.notif=+b.dataset.notif;notifset();rpc('set_settings',{notifications:!!S.notif}).catch(()=>toast('Could not save the setting.'))});
$('#menu').addEventListener('click',e=>{const b=e.target.closest('[data-rnotif],[data-badge]');if(!b)return;
  const p={};if(b.dataset.rnotif!==undefined){S.rnotif=+b.dataset.rnotif;p.rss_notifications=!!S.rnotif}else{S.badge=+b.dataset.badge;p.badge=!!S.badge}
  notifset();rpc('set_settings',p).catch(()=>toast('Could not save the setting.'))});
function imgset(){document.querySelectorAll('[data-img]').forEach(b=>b.classList.toggle('on',(b.dataset.img==='1')===!!S.img));document.querySelectorAll('[data-imgall]').forEach(b=>b.classList.toggle('on',(b.dataset.imgall==='1')===!!S.imgall))}
// "No limits": the engine then loads every picture (local network, up to 100 MB, with a Referer); pictures that failed before are tried again
$('#menu').addEventListener('click',e=>{const b=e.target.closest('[data-imgall]');if(!b)return;S.imgall=+b.dataset.imgall;imgset();saveSettings();if(S.imgall){const m=M.find(x=>x.id===S.sel);if(m&&m.real&&m.html&&(m.remote||m.imgFailed))loadImages(m,true)}});
$('#menu').addEventListener('click',e=>{const b=e.target.closest('[data-img]');if(b){S.img=+b.dataset.img;imgset();if(S.img){const m=M.find(x=>x.id===S.sel);if(m&&m.real&&m.html&&m.remote)loadImages(m,true)}}setTimeout(saveSettings,0)});
// ---- attachments ----
const fmtSize=n=>n<1024?n+' B':n<1048576?Math.round(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
function attsRow(m){
  if(!m.real||!m.atts||!m.atts.length)return '';
  return '<div class="atts">'+m.atts.map(a=>`<button data-a="saveatt" data-i="${a.index}" title="Save to your Downloads folder">\u{1F4CE} ${esc(a.name)} <span>${fmtSize(a.size)}</span></button>`).join('')+'</div>';
}
async function saveAtt(m,i){
  toast('Saving attachment\u2026');
  try{const r=await rpc('save_attachment',{...ref(m),index:i});toast(r.ok?'Saved to '+r.result.path:(r.error||'Could not save the attachment.'))}
  catch(e){toast('The mail engine is not reachable.')}
}
let cfiles=[];
const MAX_ATTACH=20*1024*1024;
const fileB64=f=>new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(String(r.result).split(',')[1]||'');r.onerror=()=>rej(r.error);r.readAsDataURL(f)});
function renderFiles(){$('#cfiles').innerHTML=cfiles.map((f,i)=>`<span class="chip">${esc(f.name)} <small>${fmtSize(f.size)}</small> <button data-rmf="${i}" title="Remove">\u2715</button></span>`).join('')}
async function addFiles(list){
  for(const f of Array.from(list||[])){
    if(cfiles.reduce((t,x)=>t+x.size,0)+f.size>MAX_ATTACH){toast('Attachments can be at most 20 MB in total.');break}
    try{cfiles.push({name:f.name,mime:f.type||'application/octet-stream',size:f.size,data:await fileB64(f)})}catch(e){toast('Could not read '+f.name)}
  }
  renderFiles();
}
$('#catt').onclick=()=>$('#cfile').click();
$('#cfile').onchange=async e=>{await addFiles(e.target.files);e.target.value=''};
$('#cfiles').addEventListener('click',e=>{const b=e.target.closest('[data-rmf]');if(b){cfiles.splice(+b.dataset.rmf,1);renderFiles()}});
// ---- writing, replying, deleting (real mail) ----
function openCompose(o){
  if(o.account&&A[o.account])$('#cf').value=o.account;
  $('#ct').value=o.to||'';$('#cc').value=o.cc||'';$('#cs').value=o.subject||'';$('#cb').value=o.isHtml?(o.body||''):textToHtml(o.body||'');
  cctx=o.ctx||null;cp.classList.add('show');
  const f=o.to?$('#cb'):$('#ct');f.focus();if(o.to)caretStart(f);base=snap();
}
async function replyReal(kind){
  const m=M[S.sel];if(!m)return;
  let r;try{r=await rpc('get_message',ref(m))}catch(e){toast('The mail engine is not reachable.');return}
  if(!r.ok){toast(r.error||'Could not load the message.');return}
  const d=r.result,me=((A[m.a]&&A[m.a].e)||'').toLowerCase(),list=s=>(s||'').split(',').map(x=>x.trim()).filter(Boolean);
  const date=new Date(d.ts*1000).toLocaleString(),who=(d.from_name?d.from_name+' ':'')+'<'+d.from_addr+'>';
  let to=[],cc=[],subject=d.subject||'',body='',ctx=null;
  if(kind==='fwd'){
    subject=/^fwd?:/i.test(subject)?subject:'Fwd: '+subject;
    body='\n\n---------- Forwarded message ----------\nFrom: '+who+'\nDate: '+date+'\nSubject: '+(d.subject||'')+'\n\n'+(d.text||'');
  }else{
    subject=/^re:/i.test(subject)?subject:'Re: '+subject;
    to=[d.from_addr];
    if(kind==='all'){const skip=new Set([me,String(d.from_addr).toLowerCase()]);cc=[...new Set(list(d.to).concat(list(d.cc)).filter(a=>!skip.has(a.toLowerCase())))]}
    body='\n\nOn '+date+', '+who+' wrote:\n'+(d.text||'').split('\n').map(l=>'> '+l).join('\n');
    ctx={inReplyTo:d.message_id||null,references:d.message_id||null};
  }
  openCompose({account:m.a,to:to.join(', '),cc:cc.join(', '),subject,body,ctx});
}
function sendReal(){
  const split=v=>v.split(/[;,]/).map(x=>x.trim()).filter(Boolean),to=split($('#ct').value),cc=split($('#cc').value);
  if(!to.length||to.concat(cc).some(x=>!x.includes('@'))){toast('Enter at least one valid recipient.');return}
  const hb=$('#cb').value,msg={account_id:$('#cf').value,to,cc,subject:$('#cs').value,body:htmlToText(hb),html:hb?wrapHtml(hb):'',in_reply_to:cctx&&cctx.inReplyTo,references:cctx&&cctx.references,attachments:cfiles.map(f=>({name:f.name,mime:f.mime,data:f.data}))};
  abRemember(to.concat(cc));
  cl();
  rpc('send_mail',msg).then(r=>toast(r.ok?'Message queued. It is sent in the background.':(r.error||'Could not send.'))).catch(()=>toast('The mail engine is not reachable.'));
}
function moveReal(m,to){
  if(m.f===to||(m.f==='trash'&&to==='trash')){toast('It is already in '+(to==='trash'?'Trash':'Spam')+'.');return}
  rpc('move_messages',{refs:[ref(m)],to}).then(r=>{if(!r.ok)toast(r.error||'Could not move the message.')}).catch(()=>toast('The mail engine is not reachable.'));
  M=M.filter(x=>x!==m);M.forEach((x,i)=>{x.id=i});S.sel=null;S.pin=null;all();
  toast(to==='trash'?'Moved to Trash.':to==='spam'?'Marked as spam.':'Moved to Inbox.');
}
let syncSig='';
setInterval(async()=>{
  if(!realMode)return;
  try{
    const s=await rpc('sync_status');if(!s.ok)return;
    // an account whose last sync failed (sign-in expired, no server...) gets a red "!" on its circle; offline is shown on its own
    const er={};if(navigator.onLine)for(const[id,x]of Object.entries(s.result))if(x.error&&A[id])er[id]=x.error;
    if(JSON.stringify(er)!==JSON.stringify(ER)){ER=er;bars()}
    const sig=JSON.stringify(Object.values(s.result).map(x=>[x.last_ok,x.syncing,x.error,x.send_error,x.outbox]));
    if(sig!==syncSig){syncSig=sig;await loadMessages();loadFeeds();
      const who=id=>A[id]?A[id].e:id,ent=Object.entries(s.result),
        serrs=ent.filter(([,x])=>x.send_error).map(([id,x])=>who(id)+' \u2013 '+x.send_error),
        errs=ent.filter(([,x])=>x.error).map(([id,x])=>who(id)+' \u2013 Sync problem: '+x.error);
      if(serrs.length)toast(serrs.join('\n'));else if(errs.length)toast(errs.join('\n'))}
  }catch(e){}
},8000);
// offline: a pill beside Read all; back online: sync right away
const offUi=()=>{const o=$('#off');if(o)o.hidden=navigator.onLine};
addEventListener('offline',()=>{offUi();ER={};bars();toast('You are offline. Showing what is saved on this computer.')});
addEventListener('online',()=>{offUi();toast('Back online. Checking for new mail\u2026');rpc('sync_now',{}).catch(()=>{});rpc('calendar_sync',{}).catch(()=>{})});
offUi();
refreshAccounts().then(ok=>{if(ok){endFirstRun();rpc('sync_now',{}).catch(()=>{});rpc('calendar_sync',{}).catch(()=>{});calLoad()}else if(NOACC&&!ls('ec.welcome',0))openWelcome();else endFirstRun()}).catch(()=>{endFirstRun()});

// ---- profile pop-up ----
let PD=null;
const PF=d=>({name:d.name,mode:d.mode,emoji:d.emoji,img:d.img,prov:A[d.k].p});
$('#psw').innerHTML=SW.map((c,i)=>(i===11?'<label class="cu" title="Custom colour"><input type="color" id="pcu" value="#0b57d0"></label>':'')+`<button data-pc="${c}" style="background:${c}" title="${c}" aria-pressed="false"></button>`).join('');
$('#pem').innerHTML=Object.entries(EMC).map(([n,s])=>`<span class="eh">${n}</span>`+s.split(' ').map(e=>`<button data-em="${e}">${e}</button>`).join('')).join('');
const MODE_HINT={logo:'Using the provider logo',letter:'Using the first letter of the name',emoji:'Pick an emoji',img:'Choose or drop a picture'};
function ppPaint(){
  const d=PD,v=A[d.k],f=PF(d),av=$('#pav');
  av.className='acc pav'+cls(f);av.style.setProperty('--pc',d.color);av.innerHTML=face(f);
  document.querySelectorAll('#psw button').forEach(b=>{const on=b.dataset.pc.toLowerCase()===String(d.color).toLowerCase();b.classList.toggle('on',on);b.setAttribute('aria-pressed',on)});
  $('#pcu').value=/^#[0-9a-f]{6}$/i.test(d.color)?d.color:'#0b57d0';
  {const cu=$('#pcu').parentNode,custom=!SW.some(c=>c.toLowerCase()===String(d.color).toLowerCase());cu.classList.toggle('set',custom);cu.style.background=custom?d.color:''}
  document.querySelectorAll('#pem button').forEach(b=>b.classList.toggle('on',d.mode==='emoji'&&b.dataset.em===d.emoji));
  document.querySelectorAll('[data-pm]').forEach(b=>b.classList.toggle('on',b.dataset.pm===d.mode));
  $('#pem').style.display=d.mode==='img'?'none':'grid';$('#pim').style.display=d.mode==='img'?'flex':'none';
  $('#phint').textContent=MODE_HINT[d.mode]||'';
  $('#pimn').textContent=d.img?'Picture chosen.':'No picture yet \u2013 the first letter is used.';
  $('#pacc').style.setProperty('--pc',v.c);
  $('#pacc').innerHTML=`${PI[v.p]?`<img class="pi" src="${PI[v.p]}" alt="">`:''}<b>${esc(v.e)}</b>`;
}
function openProfile(k){
  if(!A[k])return;const p=prof(k);
  PD={k,name:p.name,color:p.color,mode:p.mode,emoji:p.emoji,img:p.img,inall:inAll(k),notify:apNotify(k),badge:apBadge(k)};$('#pallc').checked=PD.inall;$('#pnotc').checked=PD.notify;$('#pbadc').checked=PD.badge;$('#pnott').textContent=A[k].p==='rss'?'Show notifications for new items from this account':'Show new mail notifications from this account';
  $('#pn').value=PD.name;ppPaint();$('#presign').style.display=A[k].p==='rss'?'none':'';$('#presign').textContent=isPw(A[k].p)?'Change password / servers':'Sign in again';$('#pdel').dataset.sure='';$('#pdel').textContent='Remove account';$('#pp').classList.add('show');
  const se=$('#pem button.on');if(se)se.scrollIntoView({block:'nearest'});
  $('#pn').focus();$('#pn').select();
}
$('#pallc').addEventListener('change',e=>{if(PD)PD.inall=e.target.checked});
$('#pnotc').addEventListener('change',e=>{if(PD)PD.notify=e.target.checked});
$('#pbadc').addEventListener('change',e=>{if(PD)PD.badge=e.target.checked});
const closeProfile=()=>{$('#pp').classList.remove('show');PD=null};
function saveProfile(){
  const d=PD;if(!d)return;const P={...profs()};
  P[d.k]={name:d.name.trim()||A[d.k].n,color:d.color,mode:d.mode,emoji:d.emoji,img:d.img,inall:d.inall!==false};
  PC=P;lw('ec.profiles',P);saveAcctPrefs(d.k,d.notify!==false,d.badge!==false);closeProfile();all();
}
$('#pp').addEventListener('click',e=>{
  if(e.target.id==='pp'){closeProfile();return}
  const b=e.target.closest('button');if(!b||!PD)return;
  if(b.dataset.pc)PD.color=b.dataset.pc;
  else if(b.dataset.pm)PD.mode=b.dataset.pm;
  else if(b.dataset.em!==undefined){PD.mode='emoji';PD.emoji=b.dataset.em}
  else if(b.id==='pchoose'||b.id==='pav'){$('#pfile').click();return}
  else if(b.id==='preset'){const v=A[PD.k];PD={...PD,name:v.n,color:v.c,mode:'logo',emoji:'',img:''};$('#pn').value=PD.name}
  else if(b.id==='pclear'){PD.img='';if(PD.mode==='img')PD.mode='logo'}
  else if(b.id==='presign'){const k=PD.k;closeProfile();if(isPw(A[k].p))openImap(k);else signIn(A[k].p,A[k].e);return}
  else if(b.id==='pdel'){if(b.dataset.sure!=='1'){b.dataset.sure='1';b.textContent='Click again to remove';return}const k=PD.k;closeProfile();removeAccount(k);return}
  else if(b.id==='psave'){saveProfile();return}
  else if(b.id==='pcancel'||b.id==='px'){closeProfile();return}
  else return;
  ppPaint();
});
$('#pcu').oninput=e=>{PD.color=e.target.value;ppPaint()};
$('#pn').oninput=e=>{PD.name=e.target.value;ppPaint()};
$('#pn').onkeydown=e=>{if(e.key==='Enter')saveProfile()};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&PD)closeProfile()});
// A chosen picture is cropped to a square and shrunk to 96x96 so it stays small in localStorage.
function toAvatar(f){return new Promise((res,rej)=>{const u=URL.createObjectURL(f),i=new Image();i.onload=()=>{const s=96,c=document.createElement('canvas');c.width=c.height=s;const m=Math.min(i.width,i.height);c.getContext('2d').drawImage(i,(i.width-m)/2,(i.height-m)/2,m,m,0,0,s,s);URL.revokeObjectURL(u);res(c.toDataURL('image/webp',.85))};i.onerror=()=>{URL.revokeObjectURL(u);rej()};i.src=u})}
async function setImg(f){if(!f||!PD||!/^image\//.test(f.type))return;try{PD.img=await toAvatar(f);PD.mode='img';ppPaint()}catch(x){toast('Could not read that picture.')}}
$('#pfile').onchange=e=>{const f=e.target.files[0];e.target.value='';setImg(f)};
// a picture can also be dropped on the pop-up or pasted
$('#pp').addEventListener('dragover',e=>{if(PD&&e.dataTransfer&&[...e.dataTransfer.types].includes('Files')){e.preventDefault();$('#pim').classList.add('over')}});
$('#pp').addEventListener('dragleave',e=>{if(e.target.id==='pp'||!e.relatedTarget)$('#pim').classList.remove('over')});
$('#pp').addEventListener('drop',e=>{if(!PD)return;e.preventDefault();$('#pim').classList.remove('over');setImg(e.dataTransfer.files[0])});
document.addEventListener('paste',e=>{if(!PD)return;const it=[...(e.clipboardData&&e.clipboardData.items||[])].find(x=>x.type.startsWith('image/'));if(it){e.preventDefault();setImg(it.getAsFile())}});
// arrow keys move through the colours and emoji; Tab stays inside the pop-up
function grid(el){el.addEventListener('keydown',e=>{const bs=[...el.querySelectorAll('button')],i=bs.indexOf(document.activeElement);if(i<0)return;let t=null;
  if(e.key==='ArrowRight')t=bs[i+1];else if(e.key==='ArrowLeft')t=bs[i-1];
  else if(e.key==='ArrowDown'||e.key==='ArrowUp'){const c=bs[i].getBoundingClientRect(),dn=e.key==='ArrowDown',cx=c.left+c.width/2;let best=1e9;for(const b of bs){const r=b.getBoundingClientRect();if(dn?r.top<=c.top+2:r.top>=c.top-2)continue;const sc=Math.abs(r.top-c.top)*1000+Math.abs(r.left+r.width/2-cx);if(sc<best){best=sc;t=b}}}
  else return;e.preventDefault();if(t){t.focus();t.scrollIntoView({block:'nearest'})}})}
grid($('#pem'));grid($('#psw'));
$('#pp').addEventListener('keydown',e=>{if(e.key!=='Tab')return;const f=[...$('#pp').querySelectorAll('button,input')].filter(x=>x.offsetParent!==null&&!x.disabled);if(!f.length)return;const first=f[0],last=f[f.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}});

// ---- edit (right-click) and reorder (drag) the account circles; "All" stays put ----
function ascState(){const el=$('#ac'),sc=el.querySelector('.acs');if(!sc)return;const [l,r]=el.querySelectorAll('.asc');l.disabled=sc.scrollLeft<=1;r.disabled=sc.scrollLeft+sc.clientWidth>=sc.scrollWidth-1}
$('#ac').addEventListener('click',e=>{const b=e.target.closest('.asc');if(!b)return;const sc=$('#ac .acs');sc.scrollBy({left:+b.dataset.s*sc.clientWidth*.8,behavior:'smooth'})});
$('#ac').addEventListener('scroll',ascState,true);
$('#ac').addEventListener('wheel',e=>{const sc=$('#ac .acs');if(!sc||!$('#ac').classList.contains('many')||!sc.contains(e.target))return;e.preventDefault();sc.scrollLeft+=e.deltaY||e.deltaX},{passive:false});
$('#ac').addEventListener('contextmenu',e=>{const b=e.target.closest('.acc[draggable]');if(!b)return;e.preventDefault();openProfile(b.dataset.a)});
$('#ac').addEventListener('dragstart',e=>{const b=e.target.closest('.acc[draggable]');if(!b)return;dragK=b.dataset.a;b.classList.add('drg');e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',dragK)});
$('#ac').addEventListener('dragover',e=>{
  if(!dragK)return;e.preventDefault();
  const b=e.target.closest('.acc[draggable]'),d=$('#ac .acc.drg');if(!b||!d||b===d)return;
  const r=b.getBoundingClientRect();b.parentNode.insertBefore(d,e.clientX<r.left+r.width/2?b:b.nextSibling);
});
$('#ac').addEventListener('drop',e=>e.preventDefault());
$('#ac').addEventListener('dragend',()=>{
  if(!dragK)return;
  lw('ec.order',[...document.querySelectorAll('#ac .acc[draggable]')].map(x=>x.dataset.a));
  dragK=null;all();
});

// ---- welcome card, then the sign-in credentials card ----
// First run (no account yet): the welcome card says what the app does; its Done button opens the credentials card, where the
// person uses the built-in sign-in credentials or their own (Google Cloud console, Microsoft Entra, Yahoo). Settings opens the
// credentials card alone.
let CR=null;
const CRI=Object.fromEntries(Object.keys(PI).map(k=>[k,`<img class="pi" src="${PI[k]}" alt="">`])); // real Gmail / Outlook / Yahoo logos
const CRP=[
  {k:'gmail',name:'Gmail',idl:'Google client ID',secl:'Google client secret',ph:'123…apps.googleusercontent.com',hint:'Google Cloud console → APIs & Services → Credentials → Create OAuth client ID (Desktop app). Turn on the Gmail and Google Calendar APIs.'},
  {k:'outlook',name:'Outlook',idl:'Microsoft Entra application (client) ID',secl:null,ph:'00000000-0000-0000-0000-000000000000',hint:'Microsoft Entra admin center → App registrations → New registration. Allow personal accounts, add the platform “Mobile and desktop applications” with the redirect address http://localhost, and turn on “Allow public client flows”.'}
];
const CROK='<svg class="si ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5" fill="currentColor" fill-opacity=".18"/><path d="M7.6 12.4l3 3 5.8-6.4"/></svg>';
const CRBAD='<svg class="si bad" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><circle cx="12" cy="12" r="9.5" fill="currentColor" fill-opacity=".18"/><path d="M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8"/></svg>';
function openWelcome(){$('#wl').classList.add('show')}
function wlClose(next){lw('ec.welcome',1);$('#wl').classList.remove('show');if(next)openCreds(true);else endFirstRun()}
// Each provider has its own source: "builtin" (the credentials built into Dockdragon Hub) or "own" (the person's ids).
const crBuiltin=k=>!!(CR&&CR.v&&CR.v.builtin&&CR.v.builtin[k]);
const crOwn=k=>CR.modes[k]==='own';
const crWho=k=>k==='gmail'?'Google':k==='outlook'?'Microsoft':'Yahoo';
// state of a provider's row: ok (green check), bad (red x), saved (filled in / still checking), none
function crState(k){
  if(!crOwn(k)){
    if(!crBuiltin(k))return 'none';
    return CR.bst[k]==='bad'?'bad':CR.bst[k]==='run'?'saved':'ok';
  }
  if(CR.st[k])return CR.st[k];
  const v=CR.vals[k],sv=CR.saved[k];
  if(!v.id)return 'none';
  return sv.checked&&sv.id===v.id&&!v.sec?'ok':'saved';
}
function crRows(){
  $('#crl').innerHTML=CRP.map(p=>{
    const s=crState(p.k),own=crOwn(p.k);
    const lab=own?(s==='ok'?'Verified':s==='bad'?'Failed':s==='saved'?'Not checked':'Not set'):(!crBuiltin(p.k)?'Not included':s==='bad'?'Built-in · check failed':s==='saved'?'Built-in · checking…':'Built-in');
    return `<button class="cre st-${s}${CR.sel===p.k?' on':''}" role="tab" aria-selected="${CR.sel===p.k}" data-p="${p.k}" style="--pc:${PROV[p.k].c}">${CRI[p.k]}<span>${p.name}<small>${lab}</small></span>${CROK}${CRBAD}</button>`}).join('');
}
function crKeep(){if(CR&&CR.sel)CR.vals[CR.sel]={id:$('#crid').value.trim(),sec:$('#crsec').value.trim(),rd:$('#crrd').value.trim()}}
// the Built-in / My own switch belongs to the provider that is selected
function crSwitch(){
  const k=CR.sel,own=crOwn(k),av=crBuiltin(k),sw=$('#crsw');
  sw.setAttribute('aria-checked',own);sw.disabled=!av;
  sw.title=av?'Choose the credentials for '+CRP.find(x=>x.k===k).name+' only':(CR.v?'This build has no built-in credentials for '+CRP.find(x=>x.k===k).name:'Signing in only works inside the browser');
  $('#crs1').classList.toggle('on',!own);$('#crs2').classList.toggle('on',own);
}
function crPane(){
  const p=CRP.find(x=>x.k===CR.sel),own=crOwn(p.k);
  $('#crr').style.setProperty('--pc',PROV[p.k].c);
  $('#crt').innerHTML=CRI[p.k]+'<span>'+p.name+'</span>';
  $('#crform').style.display=own?'grid':'none';
  $('#crbn').style.display=own?'none':'block';
  $('#crhint').style.display=own?'block':'none';
  $('#crhint').textContent=p.hint;
  $('#cridl').textContent=p.idl;$('#crid').placeholder=p.ph;$('#crid').value=CR.vals[p.k].id;
  $('#crsecw').style.display=p.secl?'':'none';
  $('#crrdw').style.display=p.rdl?'':'none';
  if(p.rdl){$('#crrdl').textContent=p.rdl;$('#crrd').value=CR.vals[p.k].rd;$('#crrd').placeholder=p.rdph||'https://'}
  if(p.secl){$('#crsecl').textContent=p.secl;$('#crsec').value=CR.vals[p.k].sec;$('#crsec').placeholder=CR.saved[p.k].has_secret?'Saved. Leave empty to keep it':'Client secret'}
  const m=$('#crmsg'),s=CR.st[p.k];
  m.className=s||'';m.textContent=s==='ok'?'Accepted by '+crWho(p.k)+'.':s==='bad'?(CR.err[p.k]||'Failed.'):'';
  if(!own){
    const b=CR.bst[p.k];let h;
    if(crBuiltin(p.k)){
      h='<div>Using the credentials built into Dockdragon Hub for '+p.name+'.</div>';
      h+=b==='run'?'<div class="bst run">Checking…</div>':b==='ok'?'<div class="bst ok">Accepted by '+crWho(p.k)+'.</div>':b==='bad'?'<div class="bst bad">'+esc(CR.berr[p.k]||'The check failed.')+' You can still continue.</div>':'';
      h+='<div class="bhint">If it is not working, try your own credentials.</div>';
      h+='<button type="button" class="lnk" data-act="bcheck"'+(b==='run'?' disabled':'')+'>Check again</button>';
    }else h='<div>This build has no built-in credentials for '+p.name+'. Switch to “My own” to enter yours.</div>';
    $('#crbn').innerHTML=h;
  }
}
async function crAuto(k){
  const me=CR;
  if(!me||!crBuiltin(k)||me.bst[k]==='run')return;
  me.bst[k]='run';crRows();if(me.sel===k)crPane();
  let r=null;try{r=await rpc('check_builtin_client',{provider:k})}catch(e){}
  if(CR!==me)return;
  if(r&&r.ok&&r.result&&r.result.dev)delete me.bst[k];            // page opened outside the browser: nothing to check
  else if(r&&r.ok)me.bst[k]='ok';
  else{me.bst[k]='bad';me.berr[k]=(r&&r.error)||'The mail engine did not answer.'}  // never blocks anything: Save still works
  crRows();if(me.sel===k)crPane();
}
function crMode(m){
  const k=CR.sel;CR.modes[k]=m;
  crSwitch();crRows();crPane();
  if(m==='builtin'&&crBuiltin(k)&&!CR.bst[k])crAuto(k); // checked by itself as soon as Built-in is chosen
}
function crSelect(k){crKeep();CR.sel=k;crSwitch();crRows();crPane()}
async function openCreds(first){
  CR={first,modes:{},sel:'gmail',v:null,vals:{},saved:{},st:{},err:{},bst:{},berr:{}};
  try{const r=await rpc('oauth_setup');if(r&&r.ok&&r.result&&!r.result.dev)CR.v=r.result}catch(e){}
  const v=CR.v;
  for(const p of CRP){
    const o=v&&v.own&&v.own[p.k]||{};
    CR.vals[p.k]={id:o.client_id||'',sec:'',rd:(v&&v.redirect&&v.redirect[p.k])||''};CR.saved[p.k]={id:o.client_id||'',has_secret:!!o.has_secret,checked:!!o.checked};
    const m=v&&v.modes?v.modes[p.k]:(v&&v.mode);
    CR.modes[p.k]=(m==='builtin'&&crBuiltin(p.k))?'builtin':'own';
  }
  $('#crsave').textContent=first?'Get started':'Save';
  $('#crc2').textContent=first?'Later':'Cancel';
  crSwitch();crRows();crPane();
  $('#cr').classList.add('show');
  for(const p of CRP)if(!crOwn(p.k)&&crBuiltin(p.k))crAuto(p.k); // built-in credentials are checked automatically too (they can fail as well)
}
function crClose(){$('#cr').classList.remove('show');CR=null;endFirstRun()}
async function crCheck(){
  crKeep();const k=CR.sel,v=CR.vals[k],b=$('#crcheck');
  if(!crOwn(k))return;
  b.disabled=true;b.textContent='Checking…';$('#crmsg').className='';$('#crmsg').textContent='';
  let r=null;try{r=await rpc('check_oauth_client',{provider:k,client_id:v.id,client_secret:v.sec})}catch(e){}
  b.disabled=false;b.textContent='Check';
  if(!CR||CR.sel!==k&&!CR.vals[k])return;
  if(r&&r.ok&&r.result&&r.result.dev){toast('Checking credentials only works inside the browser.');return}
  const name=CRP.find(x=>x.k===k).name;
  if(r&&r.ok){CR.st[k]='ok';toast(name+' credentials accepted.')}
  else{CR.st[k]='bad';CR.err[k]=(r&&r.error)||'The mail engine did not answer.';toast(name+': '+CR.err[k])}
  crRows();if(CR.sel===k)crPane();
}
async function crSave(){
  if(!CR)return;crKeep();
  const body={modes:{},own:{},redirect:{}};
  for(const p of CRP){
    body.modes[p.k]=CR.modes[p.k];
    if(crOwn(p.k)){const v=CR.vals[p.k];body.own[p.k]={client_id:v.id};if(p.secl)body.own[p.k].client_secret=v.sec;if(CR.st[p.k]==='ok')body.own[p.k].checked=true;else if(CR.st[p.k]==='bad')body.own[p.k].checked=false}
    if(p.rdl&&crOwn(p.k))body.redirect[p.k]=CR.vals[p.k].rd;
  }
  body.mode=CRP.some(p=>crOwn(p.k))?'own':'builtin'; // for an older engine that knows only one choice for all
  let r;try{r=await rpc('set_oauth_setup',body)}catch(e){toast('The mail engine is not reachable.');return}
  if(r&&r.ok&&r.result&&r.result.dev){toast('Saving sign-in credentials only works inside the browser.');return}
  if(!r||!r.ok){toast((r&&r.error)||'Could not save the sign-in credentials.');return}
  const first=CR.first;crClose();
  toast(first?'Ready. Add your first account.':'Sign-in credentials saved.');
  if(first){const b=document.querySelector('#ac button[title="Add account"]');if(b)setTimeout(()=>b.click(),250)}
}
$('#wl').addEventListener('click',e=>{
  if(e.target.id==='wl'||e.target.closest('#wlx')){wlClose(false);return}
  if(e.target.closest('#wldone'))wlClose(true);
});
$('#cr').addEventListener('click',e=>{
  if(!CR)return;
  if(e.target.id==='cr'||e.target.closest('#crx,#crc2')){crClose();return}
  const row=e.target.closest('[data-p]');if(row){crSelect(row.dataset.p);return}
  if(e.target.closest('#crsw')){const sw=$('#crsw');if(!sw.disabled){crKeep();crMode(crOwn(CR.sel)?'builtin':'own')}return}
  if(e.target.closest('[data-act="bcheck"]')){delete CR.bst[CR.sel];crAuto(CR.sel);return}
  if(e.target.closest('#crcheck')){crCheck();return}
  if(e.target.closest('#crsave'))crSave();
});
$('#cr').addEventListener('input',e=>{
  if(!CR||!e.target.closest('#crid,#crsec'))return;
  if(CR.st[CR.sel]){delete CR.st[CR.sel];$('#crmsg').className='';$('#crmsg').textContent=''}
  crKeep();crRows();
});
addEventListener('keydown',e=>{
  if(e.key!=='Escape')return;
  if($('#im').classList.contains('show'))imClose();
  else if($('#cr').classList.contains('show'))crClose();
  else if($('#wl').classList.contains('show'))wlClose(false);
});
$('#oauthbtn').onclick=()=>{$('#menu').classList.remove('show');openCreds(false)};

// ---- classic accounts: IMAP + SMTP with a user name and password ----
const imName=e=>{const d=String(e||'').split('@')[1]||'Mail',w=d.split('.')[0]||d;return w.charAt(0).toUpperCase()+w.slice(1)};
// Round letter badge for a provider that has no logo here (Gmail / Outlook / Yahoo use the real logos from PI).
const badge=(l,c,fg)=>svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="'+c+'"/><text x="16" y="22.6" text-anchor="middle" font-size="18" font-weight="700" fill="'+(fg||'#fff')+'" font-family="Arial,sans-serif">'+l+'</text></svg>');
const CLOUD=svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><linearGradient id="c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6cc2ff"/><stop offset="1" stop-color="#2f7cf0"/></linearGradient></defs><path d="M9.2 26.5a6.6 6.6 0 0 1-1.3-13A9 9 0 0 1 25.3 12a7.3 7.3 0 0 1-.9 14.5z" fill="url(#c)"/></svg>');
// k, name, tint colour, icon, IMAP [host, port, security], SMTP [host, port, security], what to do. The "Custom" entry comes first.
const IMP=[
  {k:'other',n:'Custom',c:'#5f6368',ic:IMAPI,i:['',993,'ssl'],s:['',465,'ssl'],note:'Ask your provider for the IMAP and SMTP server names, or look in their help pages. Many providers want an app password.'},
  {k:'gmail',n:'Gmail',c:'#ea4335',ic:PI.gmail,i:['imap.gmail.com',993,'ssl'],s:['smtp.gmail.com',465,'ssl'],note:'Gmail needs 2-Step Verification and an app password. The normal Gmail button signs in without one.'},
  {k:'outlook',n:'Outlook',c:'#0078d4',ic:PI.outlook,i:['imap-mail.outlook.com',993,'ssl'],s:['smtp-mail.outlook.com',587,'starttls'],note:'Microsoft no longer accepts normal passwords for most Outlook.com and Hotmail accounts. Use the Outlook button in the Add account list instead.'},
  {k:'yahoo',n:'Yahoo',c:'#6001d2',ic:PI.yahoo,i:['imap.mail.yahoo.com',993,'ssl'],s:['smtp.mail.yahoo.com',465,'ssl'],note:'Yahoo needs an app password (Account security → Generate app password).'},
  {k:'icloud',n:'iCloud',c:'#3693f5',ic:CLOUD,i:['imap.mail.me.com',993,'ssl'],s:['smtp.mail.me.com',587,'starttls'],note:'iCloud needs an app-specific password (Apple Account → Sign-In and Security).'},
  {k:'aol',n:'AOL',c:'#31459b',ic:badge('A','#31459b'),i:['imap.aol.com',993,'ssl'],s:['smtp.aol.com',465,'ssl'],note:'AOL needs an app password.'},
  {k:'fastmail',n:'Fastmail',c:'#0067b9',ic:badge('F','#0067b9'),i:['imap.fastmail.com',993,'ssl'],s:['smtp.fastmail.com',465,'ssl'],note:'Fastmail needs an app password (Settings → Privacy & Security).'},
  {k:'zoho',n:'Zoho',c:'#e42527',ic:badge('Z','#e42527'),i:['imap.zoho.com',993,'ssl'],s:['smtp.zoho.com',465,'ssl'],note:'Turn on IMAP access in Zoho first. Accounts in some regions use zoho.eu or zoho.in instead.'},
  {k:'gmx',n:'GMX',c:'#1c449b',ic:badge('G','#1c449b'),i:['imap.gmx.com',993,'ssl'],s:['mail.gmx.com',587,'starttls'],note:'In GMX, turn on “Allow external programs” (POP3/IMAP) first.'},
  {k:'webde',n:'WEB.DE',c:'#ffd800',ic:badge('W','#ffd800','#333'),i:['imap.web.de',993,'ssl'],s:['smtp.web.de',587,'starttls'],note:'In WEB.DE, turn on POP3/IMAP access in the settings first.'},
  {k:'maildotcom',n:'mail.com',c:'#003e7e',ic:badge('m','#003e7e'),i:['imap.mail.com',993,'ssl'],s:['smtp.mail.com',587,'starttls'],note:'If it is refused, check that IMAP access is turned on in your mail.com settings.'},
  {k:'yandex',n:'Yandex',c:'#fc3f1d',ic:badge('Y','#fc3f1d'),i:['imap.yandex.com',993,'ssl'],s:['smtp.yandex.com',465,'ssl'],note:'In Yandex Mail, allow mail programs (IMAP) and create an app password first.'},
  {k:'mailru',n:'Mail.ru',c:'#005ff9',ic:badge('@','#005ff9'),i:['imap.mail.ru',993,'ssl'],s:['smtp.mail.ru',465,'ssl'],note:'Mail.ru needs an app password for mail programs (Settings → Security).'},
  {k:'ionos',n:'IONOS',c:'#003d8f',ic:badge('I','#003d8f'),i:['imap.ionos.com',993,'ssl'],s:['smtp.ionos.com',587,'starttls'],note:'Some regions use their own country address (for example imap.ionos.de or imap.ionos.co.uk).'},
  {k:'mailbox',n:'mailbox.org',c:'#1c2d5a',ic:badge('m','#1c2d5a'),i:['imap.mailbox.org',993,'ssl'],s:['smtp.mailbox.org',465,'ssl'],note:'If you use two-factor sign-in, create an app password in mailbox.org first.'},
  {k:'posteo',n:'Posteo',c:'#d9531e',ic:badge('P','#d9531e'),i:['posteo.de',993,'ssl'],s:['posteo.de',587,'starttls'],note:'Use your full Posteo address as the user name.'},
  {k:'proton',n:'Proton Mail',c:'#6d4aff',ic:badge('P','#6d4aff'),i:['127.0.0.1',1143,'starttls'],s:['127.0.0.1',1025,'starttls'],note:'Needs the Proton Mail Bridge app running on this computer. Use the user name and password that Bridge shows, not your Proton password. Bridge uses its own local certificate, which this client may refuse.'},
  {k:'comcast',n:'Xfinity',c:'#e5243b',ic:badge('X','#e5243b'),i:['imap.comcast.net',993,'ssl'],s:['smtp.comcast.net',587,'starttls'],note:'Xfinity may need a third-party app password from your account page.'},
  {k:'att',n:'AT&amp;T',c:'#00a8e0',ic:badge('@','#00a8e0'),i:['imap.mail.att.net',993,'ssl'],s:['smtp.mail.att.net',465,'ssl'],note:'AT&amp;T needs a “secure mail key” (app password) from your AT&amp;T account.'},
  {k:'orange',n:'Orange',c:'#ff7900',ic:badge('O','#ff7900'),i:['imap.orange.fr',993,'ssl'],s:['smtp.orange.fr',465,'ssl'],note:'Orange may ask for an app password for mail programs.'},
  {k:'free',n:'Free',c:'#cd1e25',ic:badge('f','#cd1e25'),i:['imap.free.fr',993,'ssl'],s:['smtp.free.fr',465,'ssl'],note:'In Free, turn on IMAP in your mail settings first.'},
  {k:'tonline',n:'T-Online',c:'#e20074',ic:badge('T','#e20074'),i:['secureimap.t-online.de',993,'ssl'],s:['securesmtp.t-online.de',465,'ssl'],note:'T-Online needs a separate e-mail password for mail programs, created in the Customer Center.'}];
// Provider icons, drawn here (no downloads, no trademarked artwork). None of them is a square: a round glossy badge for
// the letter/word marks, and a free-standing shape where the mark is an object (cloud, envelope, plane, shield...).
const GL='<defs><radialGradient id="gl" cx=".35" cy=".25" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".38"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".2"/></radialGradient></defs>';
const disc=(c,inner)=>svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'+GL+'<circle cx="16" cy="16" r="16" fill="'+c+'"/><circle cx="16" cy="16" r="16" fill="url(#gl)"/><circle cx="16" cy="16" r="15.5" fill="none" stroke="#fff" stroke-opacity=".25"/><g transform="translate(16 16) scale(.86) translate(-16 -16)">'+inner+'</g></svg>');
const free=inner=>svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'+inner+'</svg>');
const gt=(t,size,fg,y)=>'<text x="16" y="'+(y||22.5)+'" text-anchor="middle" font-size="'+size+'" font-weight="700" fill="'+(fg||'#fff')+'" font-family="Segoe UI,Arial,sans-serif">'+t+'</text>';
const ENV=(c)=>'<path d="M6 11a2.5 2.5 0 0 1 2.5-2.5h15A2.5 2.5 0 0 1 26 11v10a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 6 21z" fill="#fff"/><path d="M7.5 11.2L16 17.6l8.5-6.4" fill="none" stroke="'+c+'" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
const IC={
  icloud:CLOUD,
  aol:disc('#31459b',gt('Aol.',11.5,'#fff',20.2)),
  fastmail:free('<defs><linearGradient id="f" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3b9cf0"/><stop offset="1" stop-color="#0a5cb8"/></linearGradient></defs><path d="M2.5 15.4L29.5 3.8l-8 24.4-5.6-8.6z" fill="url(#f)"/><path d="M15.9 19.6L29.5 3.8" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/>'),
  zoho:disc('#e42527',gt('Z',20,'#fff',23)),
  gmx:disc('#1c449b',gt('gmx',12.5,'#fff',20.4)),
  webde:disc('#ffd800',gt('web',12.5,'#2b2b2b',20.4)),
  maildotcom:free('<defs><linearGradient id="m" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a74c8"/><stop offset="1" stop-color="#003e7e"/></linearGradient></defs><rect x="1.5" y="6" width="29" height="20" rx="3.6" fill="url(#m)"/><path d="M3.2 9.2L16 18.4l12.8-9.2" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>'),
  yandex:disc('#fc3f1d',gt('\u042F',21,'#fff',23.5)),
  mailru:disc('#005ff9',gt('@',21,'#fff',23)),
  ionos:disc('#003d8f','<circle cx="16" cy="16" r="7" fill="none" stroke="#fff" stroke-width="3.2"/><circle cx="16" cy="16" r="1.8" fill="#fff"/>'),
  mailbox:free('<path d="M3 27V16.5A9.5 9.5 0 0 1 12.5 7H20a9.5 9.5 0 0 1 9.5 9.5V27z" fill="#3a58b0"/><rect x="8" y="15.5" width="14" height="3.4" rx="1.7" fill="#fff"/><rect x="26" y="2.5" width="2.2" height="9.5" fill="#3a58b0"/><path d="M28.2 2.5h3.8v4.2h-3.8z" fill="#e5484d"/>'),
  posteo:disc('#d9531e',gt('P',21,'#fff',23.3)),
  proton:free('<defs><linearGradient id="p" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b6dff"/><stop offset="1" stop-color="#5a38e8"/></linearGradient></defs><path d="M16 2l11.5 4.3v9.7c0 7-4.9 11.6-11.5 14.2C9.4 27.6 4.5 23 4.5 16V6.3z" fill="url(#p)"/><path d="M10.6 12.6h10.8v7.4H10.6z" fill="#fff"/><path d="M10.9 12.9L16 17l5.1-4.1" fill="none" stroke="#6d4aff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>'),
  comcast:disc('#e5243b',gt('X',21,'#fff',23.3)),
  att:disc('#00a8e0','<circle cx="16" cy="16" r="9.5" fill="#fff"/><path d="M7.2 12.6c5.3-2.2 12.3-2.2 17.6 0M6.6 16.6c5.6-2.4 13.2-2.4 18.8 0M7.4 20.6c5.2-2 12-2 17.2 0" stroke="#00a8e0" stroke-width="1.5" fill="none"/>'),
  orange:disc('#ff7900',gt('orange',7.2,'#fff',18.6)),
  free:disc('#cd1e25',gt('free',12,'#fff',20.4)),
  tonline:disc('#e20074',gt('T',21,'#fff',23.3))
};
IMP.forEach(p=>{if(IC[p.k])p.ic=IC[p.k]});
// POP3 server of each provider (all SSL/TLS on port 995). iCloud and Proton Mail do not offer POP3.
const POP={gmail:'pop.gmail.com',outlook:'outlook.office365.com',yahoo:'pop.mail.yahoo.com',aol:'pop.aol.com',fastmail:'pop.fastmail.com',zoho:'pop.zoho.com',gmx:'pop.gmx.com',webde:'pop3.web.de',maildotcom:'pop.mail.com',yandex:'pop.yandex.com',mailru:'pop.mail.ru',ionos:'pop.ionos.com',mailbox:'pop3.mailbox.org',posteo:'posteo.de',comcast:'mail.comcast.net',att:'inbound.att.net',orange:'pop.orange.fr',free:'pop.free.fr',tonline:'securepop.t-online.de'};
let IM=null;
const imPop=()=>!!IM&&IM.proto==='pop3';
// What to tell the person about a provider: its own note, reworded when it talks about IMAP and POP3 is chosen.
function imNote(p){
  if(!imPop())return p.note;
  if(p.k==='other')return 'Ask your provider for the POP3 and SMTP server names, or look in their help pages. Many providers want an app password.';
  if(!POP[p.k])return p.n+' does not offer POP3. Choose IMAP above, or pick another provider.';
  if(p.k==='gmail')return 'Turn on POP in Gmail (Settings → Forwarding and POP/IMAP) first. Gmail needs 2-Step Verification and an app password.';
  if(/IMAP/.test(p.note))return 'Make sure POP3 access is turned on in your '+p.n+' mail settings.'+(/app[- ]specific password|app password/i.test(p.note)?' An app password is usually needed.':'');
  return p.note;
}
function imPreset(k,keepHosts){
  const p=IMP.find(x=>x.k===k);IM.preset=k;
  document.querySelectorAll('#imps button').forEach(b=>b.classList.toggle('on',b.dataset.ip===k));
  $('#imnote').textContent=imNote(p);
  if(!keepHosts){
    const inc=imPop()?[POP[k]||'',995,'ssl']:p.i;
    $('#imih').value=inc[0];$('#imip').value=inc[1];$('#imis').value=inc[2];
    $('#imsh').value=p.s[0];$('#imsp').value=p.s[1];$('#imss').value=p.s[2];IM.touched=false;
    if(k==='other')imGuess();
  }
}
// "Other": suggest imap.<domain> (or pop.<domain>) / smtp.<domain> from the address until the person edits the servers
function imGuess(){
  if(!IM||IM.touched||IM.preset!=='other')return;
  const d=($('#imemail').value.split('@')[1]||'').trim().toLowerCase();
  $('#imih').value=d?(imPop()?'pop.':'imap.')+d:'';$('#imsh').value=d?'smtp.'+d:'';
}
// IMAP or POP3: names, default ports and the POP3-only choices follow the protocol.
function imProto(proto,fresh){
  if(!IM)return;
  IM.proto=proto==='pop3'?'pop3':'imap';const pop=imPop();
  document.querySelectorAll('#improto button').forEach(b=>b.classList.toggle('on',b.dataset.ipro===IM.proto));
  $('#imihl').textContent='Incoming mail server ('+(pop?'POP3':'IMAP')+')';
  $('#imih').placeholder=(pop?'pop':'imap')+'.example.com';$('#imip').placeholder=pop?'995':'993';
  $('#imkeepw').hidden=!pop;$('#imhint').hidden=!pop;
  $('#imsub').textContent=pop?'Any POP3 email account (sent with SMTP), signed in with a password.':'Any IMAP/SMTP email account, signed in with a password.';
  if(fresh){IM.touched=false;imPreset(IM.preset)}
}
function imMsg(t,cls){const m=$('#immsg');m.className=cls||'';m.innerHTML=t||''}
function imPayload(){
  const pop=imPop(),k=pop?'pop3_':'imap_';
  return{...(IM.id?{id:IM.id}:{}),protocol:IM.proto,email:$('#imemail').value.trim(),password:$('#impass').value,username:$('#imuser').value.trim(),
    [k+'host']:$('#imih').value.trim(),[k+'port']:$('#imip').value.trim(),[k+'security']:$('#imis').value,
    ...(pop?{pop3_delete:!$('#imkeep').checked}:{}),
    smtp_host:$('#imsh').value.trim(),smtp_port:$('#imsp').value.trim(),smtp_security:$('#imss').value}
}
async function openImap(id,proto){
  IM={id:id||null,proto:proto==='pop3'?'pop3':'imap',preset:'other',touched:false,busy:false};
  $('#imps').innerHTML=IMP.map(p=>`<button type="button" data-ip="${p.k}" style="--pc:${p.c}"><img class="pi" src="${p.ic}" alt=""><span>${p.n}</span></button>`).join('');
  $('#imemail').value='';$('#impass').value='';$('#imuser').value='';imMsg('');
  $('#imemail').readOnly=!!id;
  $('#imt').textContent=id?'Change password / servers':'Add an e-mail account';
  $('#imsave').textContent=id?'Save':'Add account';
  $('#im .imc').classList.toggle('edit',!!id);
  $('#imkeep').checked=true;
  imProto(IM.proto);
  imPreset('other');
  if(id){
    let r=null;try{r=await rpc('get_imap_account',{id})}catch(e){}
    if(!r||!r.ok||!r.result||r.result.dev){toast((r&&r.error)||'Could not read the account settings.');IM=null;return}
    const v=r.result;
    IM.proto=v.protocol==='pop3'?'pop3':'imap';imProto(IM.proto);
    const k=imPop()?'pop3_':'imap_';
    $('#imemail').value=v.email;$('#imuser').value=v.username||'';
    $('#imih').value=v[k+'host'];$('#imip').value=v[k+'port'];$('#imis').value=v[k+'security'];$('#imkeep').checked=!v.pop3_delete;
    $('#imsh').value=v.smtp_host;$('#imsp').value=v.smtp_port;$('#imss').value=v.smtp_security;
    $('#impass').placeholder='Saved. Leave empty to keep it';$('#imnote').textContent='';IM.touched=true;
  }else{$('#impass').placeholder=''}
  $('#im').classList.add('show');
  setTimeout(()=>$(id?'#impass':'#imemail').focus(),50);
}
function imClose(){$('#im').classList.remove('show');IM=null}
async function imRun(save){
  if(!IM||IM.busy)return;
  IM.busy=true;const b=save?$('#imsave'):$('#imcheck'),t=b.textContent;b.disabled=true;b.textContent=save?'Adding…':'Checking…';imMsg('');
  let r=null;try{r=await rpc(save?'save_imap_account':'check_imap_account',imPayload())}catch(e){}
  b.disabled=false;b.textContent=t;if(IM)IM.busy=false;if(!IM)return;
  if(r&&r.ok&&r.result&&r.result.dev){imMsg('This only works inside the browser.','bad');return}
  if(!r||!r.ok){const m=(r&&r.error)||'The mail engine did not answer.';imMsg(esc(m),'bad');toast(m);return}
  const v=r.result,smtp=v.smtp?'Outgoing mail works.':'Outgoing mail did not work: '+esc(String(v.smtp_error||'').replace(/^Outgoing mail \(SMTP\): /,''));
  if(!save){imMsg('<span class="ok">✓ Incoming mail works.</span><br><span class="'+(v.smtp?'ok':'bad')+'">'+(v.smtp?'✓ ':'')+smtp+'</span>');return}
  const id=v.id,email=$('#imemail').value.trim(),edit=!!IM.id;
  imClose();
  await refreshAccounts();
  toast(edit?'Saved. Syncing your mail now…':'Added '+email+'. Syncing your mail now…');
  if(!v.smtp)setTimeout(()=>toast('Sending mail will not work yet: '+String(v.smtp_error||'').replace(/^Outgoing mail \(SMTP\): /,'')),2500);
  rpc('sync_now',{}).catch(()=>{});
  if(!edit&&A[id]&&!profs()[id])openProfile(id);
}
$('#im').addEventListener('click',e=>{
  if(!IM)return;
  if(e.target.id==='im'||e.target.closest('#imx,#imcancel')){imClose();return}
  const pr=e.target.closest('[data-ipro]');if(pr){if(pr.dataset.ipro!==IM.proto)imProto(pr.dataset.ipro,true);return}
  const p=e.target.closest('[data-ip]');if(p){imPreset(p.dataset.ip);return}
  if(e.target.closest('#imcheck')){imRun(false);return}
  if(e.target.closest('#imsave'))imRun(true);
});
$('#im').addEventListener('input',e=>{
  if(!IM)return;
  if(e.target.id==='imemail')imGuess();
  else if(/^im(ih|ip|is|sh|sp|ss)$/.test(e.target.id))IM.touched=true;
  imMsg('');
});
$('#im').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT'){e.preventDefault();imRun(true)}});

// ---- top row: always a single row. When it gets crowded the search box turns into a button; pressing it opens the box as a
// flyout in front of the row (Esc or clicking away closes it, a search that is still active keeps the button lit). ----
(()=>{
  const row=document.querySelector('.row.filters'),sb=$('#sbtn'),q=$('#q');
  if(!row||!sb||!q)return;
  let raf=0;
  const fit=()=>{
    raf=0;if(!row.offsetParent)return;
    const open=row.classList.contains('sopen');
    row.classList.remove('csearch','sopen');                 // measure with the full search box
    const full=row.querySelector('.search');if(full&&full.offsetHeight)row.style.setProperty('--sh',full.offsetHeight+'px'); // the pill is as tall as the box
    const crowded=row.scrollWidth>row.clientWidth+1;
    row.classList.toggle('csearch',crowded);
    if(crowded&&open)row.classList.add('sopen');
    place();
  };
  // the flyout hangs a little under the button, not across the whole row
  const place=()=>{const w=Math.min(280,row.clientWidth-28);let l=sb.offsetLeft;if(l+w>row.clientWidth-14)l=row.clientWidth-14-w;row.style.setProperty('--sw',w+'px');row.style.setProperty('--sl',Math.max(14,l)+'px')};
  const soon=()=>{if(!raf)raf=requestAnimationFrame(fit)};
  new ResizeObserver(soon).observe(row);
  new MutationObserver(soon).observe(row,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
  window.addEventListener('load',soon);
  sb.onclick=()=>{place();row.classList.toggle('sopen');if(row.classList.contains('sopen'))setTimeout(()=>q.focus(),0)};
  q.addEventListener('keydown',e=>{if(e.key==='Escape'&&row.classList.contains('sopen')){row.classList.remove('sopen');sb.focus()}});
  q.addEventListener('blur',()=>setTimeout(()=>{if(!row.contains(document.activeElement))row.classList.remove('sopen')},150));
  soon();
})();

// ---- welcome card: shrunk as a whole when the window is too low or narrow for it, so it never scrolls ----
function wlFit(){
  const c=document.querySelector('#wl .wlc');
  c.style.zoom='';
  const z=Math.min(1,(innerHeight-28)/c.offsetHeight,(innerWidth-28)/c.offsetWidth);
  if(z<1)c.style.zoom=z;
}
addEventListener('resize',wlFit);
new MutationObserver(wlFit).observe(document.querySelector('#wl'),{attributes:true,attributeFilter:['class']});
document.fonts.ready.then(wlFit);
wlFit();

// ---- stay awake while something is being typed ----
// Power Sleep never unloads a page that has a beforeunload listener, so one is
// set only while the compose window, event editor or add-account card is open.
{
  const hold=e=>{e.preventDefault();e.returnValue=''};
  const open=[['#cp','show'],['#ev','show'],['#im','show']];
  const sync=()=>open.some(([s,c])=>$(s).classList.contains(c))?addEventListener('beforeunload',hold):removeEventListener('beforeunload',hold);
  const mo=new MutationObserver(sync);
  for(const [s] of open)mo.observe($(s),{attributes:true,attributeFilter:['class']});
  sync();
}
